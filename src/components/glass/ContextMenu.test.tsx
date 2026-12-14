/**
 * The behaviours that make the menu feel like an AppKit one rather than a list
 * of buttons: one highlight shared by pointer and keys, focus left where it was,
 * release-to-choose with the right button, and a dismissing click that does
 * not also land on what is underneath.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextMenu, type ContextMenuEntry } from './ContextMenu';

// jsdom has no PointerEvent, and without one `button` never reaches a handler.
if (typeof window.PointerEvent === 'undefined') {
  // @ts-expect-error — a MouseEvent carries every field these tests read.
  window.PointerEvent = class extends MouseEvent {};
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(props: { retainFocus?: boolean; openedByKeyboard?: boolean } = {}) {
  const copy = vi.fn();
  const paste = vi.fn();
  const onClose = vi.fn();
  const items: ContextMenuEntry[] = [
    { id: 'copy', label: 'Copy', onSelect: copy },
    { id: 'disabled', label: 'Cut', disabled: true, onSelect: vi.fn() },
    null,
    { id: 'paste', label: 'Paste', onSelect: paste },
  ];
  const outside = vi.fn();
  render(
    <>
      <textarea aria-label="editor" />
      <button type="button" onClick={outside}>
        outside
      </button>
      <ContextMenu point={{ x: 10, y: 10 }} items={items} onClose={onClose} {...props} />
    </>,
  );
  return { copy, paste, onClose, outside, menu: screen.getByRole('menu') };
}

const key = (key: string) =>
  fireEvent.keyDown(window, { key, bubbles: true, cancelable: true });

describe('ContextMenu', () => {
  it('moves one highlight with arrows, skipping disabled rows, and chooses on Return', () => {
    const { menu, paste, onClose } = setup();
    expect(menu.getAttribute('aria-activedescendant')).toBeNull();
    key('ArrowDown');
    expect(menu.getAttribute('aria-activedescendant')).toBe('nb-menu-item-copy');
    key('ArrowDown');
    expect(menu.getAttribute('aria-activedescendant')).toBe('nb-menu-item-paste');
    key('Enter');
    expect(paste).toHaveBeenCalledOnce();
    // The row blinks before the menu goes.
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(120));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('highlights the row under the pointer and type-selects by label', () => {
    const { menu } = setup();
    fireEvent.pointerMove(screen.getByRole('menuitem', { name: 'Paste' }));
    expect(menu.getAttribute('aria-activedescendant')).toBe('nb-menu-item-paste');
    key('c');
    expect(menu.getAttribute('aria-activedescendant')).toBe('nb-menu-item-copy');
  });

  it('ignores a stationary release when the menu overlaps its opening point', () => {
    const { copy } = setup();
    fireEvent.pointerUp(screen.getByRole('menuitem', { name: 'Copy' }), {
      button: 2,
      clientX: 10,
      clientY: 10,
    });
    expect(copy).not.toHaveBeenCalled();
  });

  it('chooses the row the right button is released over', () => {
    const { copy } = setup();
    fireEvent.pointerUp(screen.getByRole('menuitem', { name: 'Copy' }), { button: 2 });
    expect(copy).toHaveBeenCalledOnce();
  });

  it('leaves focus where it was unless opened from the keyboard', () => {
    const { menu } = setup();
    expect(document.activeElement).not.toBe(menu);
  });

  it('takes focus and highlights the first row when opened from the keyboard', () => {
    const { menu } = setup({ openedByKeyboard: true });
    expect(document.activeElement).toBe(menu);
    expect(menu.getAttribute('aria-activedescendant')).toBe('nb-menu-item-copy');
  });

  it('with retainFocus, the dismissing click does not reach what is underneath', () => {
    const { onClose, outside } = setup({ retainFocus: true });
    const target = screen.getByRole('button', { name: 'outside' });
    fireEvent.pointerDown(target, { button: 0 });
    fireEvent.mouseDown(target, { button: 0 });
    fireEvent.pointerUp(target, { button: 0 });
    fireEvent.click(target);
    expect(onClose).toHaveBeenCalled();
    expect(outside).not.toHaveBeenCalled();
    // The next click is the student's again.
    act(() => vi.advanceTimersByTime(1));
    fireEvent.click(target);
    expect(outside).toHaveBeenCalledOnce();
  });
});

describe('submenus', () => {
  function submenu() {
    const move = vi.fn();
    const close = vi.fn();
    const { unmount } = render(
      <ContextMenu
        openedByKeyboard
        point={{ x: 30, y: 20 }}
        onClose={close}
        items={[
          {
            id: 'move',
            label: 'Move to',
            submenu: [
              {
                id: 'unavailable',
                label: 'Unavailable',
                disabled: true,
                onSelect: vi.fn(),
              },
              { id: 'inbox', label: 'Inbox', onSelect: move },
            ],
          },
          { id: 'pin', label: 'Pin', onSelect: vi.fn() },
        ]}
      />,
    );
    return {
      move,
      unmount,
      close,
      parent: screen.getByRole('menu'),
      trigger: screen.getByRole('menuitem', { name: 'Move to' }),
    };
  }

  it('enters the submenu, skips disabled rows and backs out one level at a time', () => {
    const { close, parent, trigger } = submenu();
    key('ArrowRight');
    const child = screen.getByRole('menu', { name: 'Move to' });
    expect(document.activeElement).toBe(child);
    expect(child.getAttribute('aria-activedescendant')).toBe('nb-menu-item-inbox');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    key('ArrowLeft');
    expect(document.activeElement).toBe(parent);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    key('Enter');
    key('Escape');
    expect(close).not.toHaveBeenCalled();
    key('Escape');
    expect(close).toHaveBeenCalledOnce();
  });

  it('cancels the delayed close when the menu has already gone away', () => {
    const { close, trigger, unmount } = submenu();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Inbox' }));
    unmount();
    act(() => vi.advanceTimersByTime(120));
    expect(close).not.toHaveBeenCalled();
  });

  it('keeps the branch open across a diagonal move and runs only the child action', () => {
    const { move, close, trigger } = submenu();
    fireEvent.pointerMove(trigger);
    act(() => vi.advanceTimersByTime(200));
    const inbox = screen.getByRole('menuitem', { name: 'Inbox' });
    fireEvent.pointerMove(screen.getByRole('menuitem', { name: 'Pin' }));
    fireEvent.pointerOver(inbox);
    act(() => vi.advanceTimersByTime(200));
    expect(inbox.isConnected).toBe(true);
    fireEvent.pointerDown(inbox, { button: 0 });
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(inbox);
    expect(move).toHaveBeenCalledOnce();
    act(() => vi.advanceTimersByTime(120));
    expect(close).toHaveBeenCalledOnce();
  });
});
