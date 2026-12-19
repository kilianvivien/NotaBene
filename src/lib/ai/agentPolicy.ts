import { z } from 'zod';
import { advanceAgent } from '@/lib/adapters/ai/agentStep';
import { AgentToolNameSchema, type AgentToolName } from '@/lib/schema';

const reply = z.object({
  state: z.looseObject({
    tokensUsed: z.number(),
    toolCalls: z.number(),
    questions: z.number(),
    condensations: z.number(),
  }),
  effect: z.object({
    action: z.enum([
      'next',
      'time',
      'tokens',
      'condense',
      'decide',
      'done',
      'ask',
      'decline',
      'tools',
      'execute',
    ]),
    indices: z.array(z.number().int().nonnegative()).optional(),
    parallel: z.boolean().optional(),
    notes: z.array(z.string().nullable()).optional(),
    stop: z.number().int().nonnegative().nullish(),
    stuck: AgentToolNameSchema.nullish(),
  }),
});

/** Intern exact call identities locally. Large tool arguments never have to
 * make a round trip to count duplicate calls. Each instance owns one run. */
export class AgentPolicy {
  private state?: z.infer<typeof reply>['state'];
  private identities = new Map<string, number>();
  identity(call: { tool: AgentToolName; arguments: Record<string, unknown> }) {
    const value = call.tool + ' ' + JSON.stringify(call.arguments);
    const key = this.identities.get(value) ?? this.identities.size;
    this.identities.set(value, key);
    return { tool: call.tool, key };
  }
  async advance(event: Record<string, unknown>) {
    const { state, effect } = reply.parse(
      JSON.parse(await advanceAgent(JSON.stringify({ state: this.state, event }))),
    );
    this.state = state;
    return effect;
  }
  get usage() {
    const { tokensUsed, toolCalls } = this.state!;
    return { tokensUsed, toolCalls };
  }
  get counts() {
    const { questions, condensations } = this.state!;
    return { ...this.usage, questions, condensations };
  }
}
