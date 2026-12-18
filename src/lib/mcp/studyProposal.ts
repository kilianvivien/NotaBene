/** The bridge may ask for a provider result or a rendered block. This path
 * has no mutation command. Only Rust decides whether and where it lands. */
import { z } from 'zod';
import i18n from '@/lib/i18n';
import { fail, ok, readNoteCommand, type CommandResult } from '@/lib/commands';
import { proposeSynthesisCommand } from '@/lib/commands/aiCommands';
import { defineTermCommand } from '@/lib/commands/defineCommands';
import { reviewLectureForToolCommand } from '@/lib/commands/reviewCommands';
import { proposeImageDrawingCommand } from '@/lib/commands/imageDrawingCommands';
import {
  flashcardBlocks,
  proposeFlashcardsCommand,
  proposeDiagramCommand,
  proposeMindMapCommand,
} from '@/lib/commands/studyCommands';
import { drawingNode } from '@/lib/diagram/mermaid';
import { inlineImages } from '@/lib/notes/imageTargets';
import { overBounds, TOOL_CALL_BOUNDS } from '@/lib/schema';
import {
  DefineArgs,
  ReviewLectureArgs,
  GenerateFlashcardsArgs,
  VisualizeNoteArgs,
  SynthesizeNotesArgs,
} from './toolHandlers';

const request = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('define'), args: DefineArgs }),
  z.object({ tool: z.literal('review_lecture'), args: ReviewLectureArgs }),
  z.object({ tool: z.literal('generate_flashcards'), args: GenerateFlashcardsArgs }),
  z.object({ tool: z.literal('visualize_note'), args: VisualizeNoteArgs }),
  z.object({ tool: z.literal('synthesize_notes'), args: SynthesizeNotesArgs }),
]);

export async function studyProposal(input: unknown): Promise<CommandResult<unknown>> {
  if (overBounds(input, TOOL_CALL_BOUNDS))
    return fail('invalid_input', 'Study request too large');
  const proposal = request.safeParse(input);
  if (!proposal.success) return fail('invalid_input', 'Invalid study request');
  const { tool, args } = proposal.data;
  switch (tool) {
    case 'define':
      return defineTermCommand(args);
    case 'review_lecture':
      return reviewLectureForToolCommand(args, {});
    case 'synthesize_notes':
      return proposeSynthesisCommand(args);
    case 'generate_flashcards': {
      const deck = await proposeFlashcardsCommand(args);
      if (!deck.ok) return deck;
      if (!deck.value.cards.length) return fail('invalid_input', 'the deck is empty');
      return ok({
        blocks: flashcardBlocks(deck.value),
        deckTitle: deck.value.title,
        cards: deck.value.cards.length,
      });
    }
    case 'visualize_note': {
      if (args.imageAssetId) {
        const note = await readNoteCommand(args.noteId);
        if (!note.ok) return note;
        const image = inlineImages(note.value.doc).filter(
          (item) => item.assetId === args.imageAssetId,
        )[args.imageOccurrence];
        if (!image) return fail('not_found', i18n.t('imageDrawing.imageNotFound'));
        const drawing = await proposeImageDrawingCommand({
          noteId: args.noteId,
          path: image.path,
          image: image.image,
        });
        if (!drawing.ok) return drawing;
        const { scene, plan } = drawing.value;
        return ok({
          blocks: [drawingNode(scene, plan.title)],
          imageDrawingWarnings: plan.warnings,
        });
      }
      if (args.kind === 'mindmap') {
        const result = await proposeMindMapCommand(args.noteId);
        if (!result.ok) return result;
        const { map, svg } = result.value;
        return ok({
          blocks: [{ type: 'mindMap', attrs: { data: map, svg, title: map.title } }],
        });
      }
      const diagram = await proposeDiagramCommand(args.noteId);
      if (!diagram.ok) return diagram;
      return ok({
        blocks: [drawingNode(diagram.value.scene, diagram.value.answer.title)],
      });
    }
  }
}
