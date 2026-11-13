/**
 * Undo and redo for the editor. Each entry is a whole snapshot, so undoing
 * is just putting one back. Changes made in quick succession under one key
 * (typing in a field, dragging a node) become one step.
 */
export class EditHistory<T> {
  private past: T[] = []
  private future: T[] = []
  private lastKey: string | undefined
  private lastAt = 0

  constructor(
    private readonly limit = 100,
    private readonly coalesceMs = 800
  ) {}

  /** Call with the state as it is just before a change. */
  checkpoint(state: T, key?: string, now = Date.now()): void {
    if (key !== undefined && key === this.lastKey && now - this.lastAt < this.coalesceMs) {
      this.lastAt = now
      return
    }
    this.past.push(state)
    if (this.past.length > this.limit) this.past.shift()
    this.future = []
    this.lastKey = key
    this.lastAt = now
  }

  undo(current: T): T | undefined {
    const previous = this.past.pop()
    if (previous === undefined) return undefined
    this.future.push(current)
    this.lastKey = undefined
    return previous
  }

  redo(current: T): T | undefined {
    const next = this.future.pop()
    if (next === undefined) return undefined
    this.past.push(current)
    this.lastKey = undefined
    return next
  }

  get canUndo() {
    return this.past.length > 0
  }
  get canRedo() {
    return this.future.length > 0
  }

  clear(): void {
    this.past = []
    this.future = []
    this.lastKey = undefined
  }
}
