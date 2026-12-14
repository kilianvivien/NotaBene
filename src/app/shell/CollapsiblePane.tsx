/**
 * A side pane that collapses by width instead of unmounting.
 *
 * Toggling the sidebar used to be a jump cut: the pane vanished and everything
 * to its right snapped left. Animating the width means the note list slides
 * into the space, which is both calmer and easier to follow — you can see where
 * the pane went, so finding it again is not a hunt.
 *
 * The pane stays mounted while collapsed, so it also keeps its scroll position.
 * `inert` is what keeps that honest: a zero-width pane must not be reachable by
 * Tab or readable by VoiceOver just because it is technically still there.
 *
 * `relative` is load-bearing, not decoration. `overflow: hidden` on a statically
 * positioned box does not clip absolutely positioned descendants — they resolve
 * against the nearest *positioned* ancestor instead. The `sr-only` spans inside
 * the inspector's segmented control are absolutely positioned, so with the
 * inspector collapsed they escaped a zero-width pane, landed 280px past the
 * right edge, and gave the whole window a horizontal scrollbar it could never
 * legitimately need. Making the pane a containing block is what closes that.
 */
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils/cn';

interface CollapsiblePaneProps {
  open: boolean;
  /** The pane's own width, in pixels. Its child keeps this width throughout,
   * so the content never reflows on the way out. */
  width: number;
  /** Which window edge the pane sits against. Its content is pinned to that
   * edge, so a closing pane slides off it rather than being wiped from the
   * other side — the inspector used to lose its right half first. */
  edge?: 'start' | 'end';
  children: ReactNode;
}

export function CollapsiblePane({
  open,
  width,
  edge = 'start',
  children,
}: CollapsiblePaneProps) {
  return (
    <div
      inert={!open}
      aria-hidden={!open}
      className={cn(
        'pane-collapse relative shrink-0 overflow-hidden',
        !open && 'opacity-0',
      )}
      style={{ width: open ? width : 0 }}
    >
      <div
        style={{ width }}
        data-edge={edge}
        className={cn(
          'nb-pane-content absolute inset-y-0',
          edge === 'end' ? 'right-0' : 'left-0',
        )}
      >
        {children}
      </div>
    </div>
  );
}
