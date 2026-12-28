// In-memory follow-up queue for Theia's chat composer.
//
// The composer stays available while a turn is running: submitting text while
// a turn runs appends to this queue instead of aborting the turn. When the turn
// ends normally the next queued message is sent automatically. Stopping or
// failing a turn pauses the queue; a paused queue only drains after an explicit
// resume ("Send queued messages"). Nothing here is durable or server-side.

export interface QueuedMessage {
  id: number;
  text: string;
}

export interface ConversationQueueState {
  items: QueuedMessage[];
  nextId: number;
  paused: boolean;
}

export function createConversationQueue(): ConversationQueueState {
  return { items: [], nextId: 1, paused: false };
}

/**
 * Append a follow-up. Empty/whitespace text is ignored. Enqueuing into a
 * paused queue keeps it paused; the user still resumes explicitly.
 */
export function enqueueMessage(state: ConversationQueueState, text: string): ConversationQueueState {
  const trimmed = text.trim();
  if (!trimmed) return state;
  return {
    ...state,
    items: [...state.items, { id: state.nextId, text: trimmed }],
    nextId: state.nextId + 1,
  };
}

/** Remove one item by id. Removing the last item clears the paused state. */
export function removeQueuedMessage(state: ConversationQueueState, id: number): ConversationQueueState {
  const items = state.items.filter((item) => item.id !== id);
  if (items.length === state.items.length) return state;
  return { ...state, items, paused: items.length === 0 ? false : state.paused };
}

/**
 * Take the next item in FIFO order when the queue is not paused. Returns the
 * item and the remaining state, or `null` with the original state otherwise.
 */
export function takeNextQueuedMessage(state: ConversationQueueState): {
  item: QueuedMessage | null;
  state: ConversationQueueState;
} {
  if (state.paused || state.items.length === 0) return { item: null, state };
  const [item, ...rest] = state.items;
  return { item, state: { ...state, items: rest, paused: false } };
}

/** Pause draining (on stop or error). No-op when nothing is queued. */
export function pauseQueue(state: ConversationQueueState): ConversationQueueState {
  if (state.items.length === 0 || state.paused) return state;
  return { ...state, paused: true };
}

/** Resume a paused queue. Resume itself does not start a turn. */
export function resumeQueue(state: ConversationQueueState): ConversationQueueState {
  if (!state.paused) return state;
  return { ...state, paused: false };
}

/** True when the component should start the next queued turn. */
export function shouldDrainQueue(state: ConversationQueueState, running: boolean): boolean {
  return !running && !state.paused && state.items.length > 0;
}
