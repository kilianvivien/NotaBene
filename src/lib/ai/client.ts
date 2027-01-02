/**
 * The one place a model is actually called.
 *
 * Retry, timeout, cancellation, streaming and preflight live here rather than
 * in each feature, because every one of them is a decision you want made the
 * same way whether the user pressed Rewrite or asked a question. Features
 * describe *what* to ask; this decides how long to wait and when to give up.
 *
 * The cancel button is the reason streaming exists at all. A student who
 * pointed a 70-billion-parameter local model at a forty-page lecture note needs
 * to be able to change their mind, and a spinner they cannot interrupt is worse
 * than no progress indicator at all.
 */
import { defaultReasoningEffort, IMAGE_INPUT_TOKENS } from './budgets';
import { aiTransport, appleFm } from '@/lib/adapters';
import {
  buildRequest,
  parseResponse,
  parseStreamError,
  parseStreamFrame,
  readStreamUsage,
  readUsage,
  ProviderRefusalError,
  streamFrameTruncated,
  ProviderTruncationError,
} from './protocols';
import type { AiCall, AiUsage, ResolvedProvider } from './protocols';
import { reportStage, type AiStage } from './stage';

/** Default ceiling for one call. Generous because a local model on a laptop is
 * genuinely slow, and a timeout that fires mid-answer is the worst outcome. */
export const DEFAULT_TIMEOUT_MS = 180_000;

/** Transient failures only. A 401 will still be a 401 in four seconds. */
const RETRY_STATUSES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;

export interface AiRunOptions {
  signal?: AbortSignal;
  /** Called with each token as it arrives. Its presence is what turns
   * streaming on — a caller that cannot show partial text gains nothing from
   * it and loses the cleaner error reporting of a whole response. */
  onToken?(text: string): void;
  /** Called as each attempt starts, so a caller counting streamed progress
   * can start again when a retry or a JSON repair replaces the answer. */
  onAttempt?(): void;
  /** A whole response: the ceiling on the call. A stream: the longest silence
   * allowed — a model still sending reasoning or text is given all the time
   * it needs, bounded by its output allowance and the student's Cancel. */
  timeoutMs?: number;
  /** Each structured exchange's size, repairs included, in estimated tokens,
   * for a caller that owes someone an account of what a call cost. */
  onUsage?(tokens: number): void;
  /** What the wait is for, when it is not a first answer. */
  stage?: AiStage;
  /** What the provider itself says a text answer cost, when it says so. */
  onProviderUsage?(usage: AiUsage): void;
}

export class AiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable = false,
    readonly code?: 'context_too_large' | 'provider_refusal' | 'output_truncated',
  ) {
    super(message);
    this.name = 'AiError';
  }
}

/**
 * Rough token count. Used for the preflight figure the UI shows before a run
 * and for the hard input ceiling, neither of which needs to be exact — they
 * need to catch "you are about to send a 300-page book".
 *
 * ~3.6 characters per token splits the difference between English and French;
 * French runs longer per token, and half this app's users write in it.
 */
export function estimateTokens(text: string, charsPerToken = 3.6): number {
  return Math.ceil(text.length / charsPerToken);
}

/** Refuse rather than send. The number is well under every current model's
 * window, so hitting it means something is wrong with the selection, not with
 * the model. */
export const MAX_INPUT_TOKENS = 150_000;

export interface Preflight {
  characters: number;
  estimatedTokens: number;
  inputLimitTokens: number;
  maxOutputTokens: number;
  withinLimit: boolean;
}

export function preflight(
  call: Pick<AiCall, 'messages'> & Partial<Pick<AiCall, 'provider' | 'maxTokens'>>,
  exactTokens?: number,
): Preflight {
  const characters = call.messages.reduce(
    (total, message) => total + message.content.length,
    0,
  );
  const definition = call.provider?.definition;
  const estimatedTokens =
    exactTokens ??
    Math.ceil(characters / (definition?.charsPerToken ?? 3.6)) +
      call.messages.reduce(
        (total, message) => total + (message.images?.length ?? 0) * IMAGE_INPUT_TOKENS,
        0,
      );
  const contextTokens = definition?.contextTokens;
  const requestedOutput = Math.max(1, call.maxTokens ?? 1);
  const maxOutputTokens = contextTokens
    ? Math.min(requestedOutput, Math.max(0, contextTokens - estimatedTokens))
    : requestedOutput;
  const inputLimitTokens = Math.min(
    MAX_INPUT_TOKENS,
    contextTokens ? Math.max(0, contextTokens - maxOutputTokens) : MAX_INPUT_TOKENS,
  );
  return {
    characters,
    estimatedTokens,
    inputLimitTokens,
    maxOutputTokens,
    withinLimit: estimatedTokens <= inputLimitTokens && maxOutputTokens > 0,
  };
}

export async function runAi(call: AiCall, options: AiRunOptions = {}): Promise<string> {
  return execute(call, options, (provider, body) => {
    const text = parseResponse(provider, body);
    const usage = options.onProviderUsage && readUsage(JSON.parse(body));
    if (usage) options.onProviderUsage?.(usage);
    return text;
  });
}

/**
 * The same call — preflight, retry, timeout, cancellation — with a caller's
 * own reading of the response body, for the one caller whose answer is not
 * text: native tool calls come back as structured blocks, and flattening them
 * to a string first would throw away exactly what was asked for. Never
 * streams.
 */
export async function runAiParsed<T>(
  call: AiCall,
  parse: (provider: ResolvedProvider, body: string) => T,
  options: AiRunOptions = {},
): Promise<T> {
  return execute({ ...call, stream: false }, { ...options, onToken: undefined }, parse);
}

async function execute<T>(
  call: AiCall,
  options: AiRunOptions,
  parse: (provider: ResolvedProvider, body: string) => T,
): Promise<T> {
  let check = preflight(call);
  const contextTokens = call.provider.definition.contextTokens;
  if (
    call.provider.definition.id === 'apple' &&
    contextTokens &&
    check.estimatedTokens >= contextTokens * 0.75 &&
    check.estimatedTokens <= contextTokens * 1.25
  ) {
    try {
      const exactTokens = await appleFm.countTokens(
        call.messages.map((message) => message.content).join('\n\n'),
      );
      check = preflight(call, exactTokens);
    } catch {
      // The estimate is deliberately conservative. An unavailable tokenizer
      // must not turn a usable provider call into a platform failure.
    }
  }
  if (!check.withinLimit) {
    throw new AiError(
      `input is about ${check.estimatedTokens} tokens, over the ${check.inputLimitTokens} limit`,
      undefined,
      false,
      call.provider.definition.contextTokens ? 'context_too_large' : undefined,
    );
  }

  const prepared =
    check.maxOutputTokens < call.maxTokens
      ? { ...call, maxTokens: check.maxOutputTokens }
      : call;

  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    reportStage(options.signal, attempt > 1 ? 'retrying' : (options.stage ?? 'waiting'));
    try {
      return await attemptCall(prepared, options, parse);
    } catch (error) {
      lastError = error;
      const retryable = error instanceof AiError && error.retryable;
      if (!retryable || attempt === MAX_ATTEMPTS || options.signal?.aborted) break;
      // Exponential, because the common retryable case is a rate limit and
      // hammering it is how you stay rate-limited.
      await delay(600 * 2 ** (attempt - 1), options.signal);
    }
  }
  throw lastError instanceof Error ? lastError : new AiError(String(lastError));
}

async function attemptCall<T>(
  call: AiCall,
  options: AiRunOptions,
  parse: (provider: ResolvedProvider, body: string) => T,
): Promise<T> {
  const streaming = Boolean(options.onToken);
  const request = buildRequest({
    ...call,
    reasoningEffort: call.reasoningEffort ?? defaultReasoningEffort(call.provider),
    stream: streaming,
  });
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timeout);
    timeout = setTimeout(
      () => controller.abort(new DOMException('timed out', 'TimeoutError')),
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
  };
  arm();
  options.onAttempt?.();
  const forward = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener('abort', forward, { once: true });

  let received = false;
  const alive = () => {
    received = true;
    arm();
  };

  try {
    if (options.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const signed = { ...request, signal: controller.signal };
    // Only text streams; `runAiParsed` never passes `onToken`, so a parsed
    // call always takes the whole-response path.
    return streaming
      ? ((await readStream(call, signed, options, alive)) as T)
      : await readWhole(call, signed, controller.signal, parse);
  } catch (error) {
    // Once aborted, why is the abort's reason, not whatever the transport
    // threw: the desktop stream reports a cancel as a plain "cancelled" error,
    // which would otherwise read as an unreachable — and retryable — provider.
    const failure = asAiError(
      controller.signal.aborted ? controller.signal.reason : error,
    );
    // A stream that had begun is not replayed: the answer is already paid
    // for in part, and a second attempt would take as long again.
    if (received && failure.retryable)
      throw new AiError(failure.message, failure.status, false, failure.code);
    throw failure;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', forward);
  }
}

/**
 * Give up on a promise the moment the signal says so.
 *
 * A `fetch` rejects on abort by itself; a call handed across the Tauri bridge
 * does not — it settles when Rust settles it, and Rust is busy waiting for the
 * model. Cancellation still reaches the provider (the transport invokes
 * `ai_cancel`), but the student pressed a button and is owed the interface
 * back now, not whenever the last token lands.
 *
 * `work` keeps its handlers either way, so the losing branch is never an
 * unhandled rejection.
 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason ?? new DOMException('aborted', 'AbortError'));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

async function readWhole<T>(
  call: AiCall,
  request: Parameters<typeof aiTransport.request>[0],
  signal: AbortSignal,
  parse: (provider: ResolvedProvider, body: string) => T,
): Promise<T> {
  const response = await untilAborted(aiTransport.request(request), signal);
  if (response.status >= 400) {
    const detail = extractMessage(response.body);
    if (isContextOverflow(detail)) {
      throw new AiError(detail, response.status, false, 'context_too_large');
    }
    throw new AiError(
      describeStatus(response.status, response.body),
      response.status,
      RETRY_STATUSES.has(response.status),
    );
  }
  return parse(call.provider, response.body);
}

async function readStream(
  call: AiCall,
  request: Parameters<typeof aiTransport.stream>[0],
  options: AiRunOptions,
  alive: () => void,
): Promise<string> {
  let text = '';
  let usage: AiUsage | undefined;
  for await (const payload of aiTransport.stream(request)) {
    // Any frame is a sign of life, reasoning included: a thinking model can
    // send nothing visible for minutes and still be working.
    alive();
    const failure = parseStreamError(payload);
    if (failure) {
      throw new AiError(
        failure,
        undefined,
        false,
        isContextOverflow(failure) ? 'context_too_large' : undefined,
      );
    }

    if (options.onProviderUsage) usage = readStreamUsage(payload, usage);
    const delta = parseStreamFrame(call.provider, payload);
    if (delta) {
      text += delta;
      options.onToken?.(delta);
    }
    // Prose cut short is still worth showing; a cut JSON document is not, and
    // reading it as malformed would buy a second, equally long, repair call.
    if (call.json && streamFrameTruncated(payload)) throw new ProviderTruncationError();
  }
  if (!text) throw new AiError('the model returned nothing');
  if (usage) options.onProviderUsage?.(usage);
  return text;
}

/**
 * Matched by name, not `instanceof DOMException`: an abort reason can come from
 * another realm's `DOMException` (an `AbortController` from a different global,
 * as jsdom under Vitest 4 hands out), and a cancel misread as "could not reach
 * the provider" is exactly the message a student should never get.
 */
function errorNamed(error: unknown, name: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === name
  );
}

/** Turn transport-level failures into something a person can act on. */
function asAiError(error: unknown): AiError {
  if (error instanceof AiError) return error;
  if (error instanceof ProviderRefusalError) {
    return new AiError(error.detail, undefined, false, 'provider_refusal');
  }
  if (error instanceof ProviderTruncationError) {
    return new AiError(error.message, undefined, false, 'output_truncated');
  }
  if (errorNamed(error, 'AbortError')) {
    return new AiError('cancelled');
  }
  // Not retried: a generation that outlasted the timeout will outlast it
  // again, and three silent attempts turned one slow answer into ten minutes.
  if (errorNamed(error, 'TimeoutError')) {
    return new AiError('the provider did not answer in time', undefined, false);
  }

  const message = error instanceof Error ? error.message : String(error);
  // The Rust transport reports a failed stream as "<status> <body>"; recover
  // the status so retry and the message stay as good as on the whole-response
  // path.
  const status = Number(/^(\d{3})\b/.exec(message)?.[1] ?? NaN);
  if (Number.isFinite(status)) {
    const detail = extractMessage(message.slice(4));
    if (isContextOverflow(detail)) {
      return new AiError(detail, status, false, 'context_too_large');
    }
    return new AiError(
      describeStatus(status, message.slice(4)),
      status,
      RETRY_STATUSES.has(status),
    );
  }
  // A network-level failure — endpoint down, laptop asleep, Ollama not
  // running — is worth one more go. It is also the one failure whose native
  // message ("Failed to fetch", "error sending request") tells a student
  // nothing at all, so it gets the endpoint named back at them.
  return new AiError(`could not reach the provider (${message})`, undefined, true);
}

function isContextOverflow(message: string): boolean {
  return message.toLowerCase().includes("exceeded the model's context size");
}

function describeStatus(status: number, body: string): string {
  const detail = extractMessage(body);
  const prefix =
    status === 401 || status === 403
      ? 'the provider rejected the API key'
      : status === 404
        ? 'the provider does not know that model or endpoint'
        : status === 429
          ? 'the provider is rate-limiting this key'
          : `the provider returned ${status}`;
  return detail ? `${prefix}: ${detail}` : prefix;
}

function extractMessage(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === 'object' && parsed !== null) {
      const error = (parsed as { error?: unknown }).error;
      if (typeof error === 'string') return error;
      if (typeof error === 'object' && error !== null) {
        const message = (error as { message?: unknown }).message;
        if (typeof message === 'string') return message;
      }
      const message = (parsed as { message?: unknown }).message;
      if (typeof message === 'string') return message;
    }
  } catch {
    // Not JSON. The raw text is still better than nothing, trimmed so an HTML
    // error page does not become the whole toast.
  }
  return body.trim().slice(0, 200);
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('aborted', 'AbortError'));
      },
      { once: true },
    );
  });
}
