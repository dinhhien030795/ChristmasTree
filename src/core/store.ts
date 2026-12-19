/** Minimal observable store used to bridge the engine and React UI without per-frame re-renders. */
export class Store<T extends object> {
  private value: T;
  private listeners = new Set<() => void>();

  constructor(initial: T) {
    this.value = initial;
  }

  get = (): T => this.value;

  set(patch: Partial<T>): void {
    let changed = false;
    for (const k in patch) {
      if (!Object.is(this.value[k], patch[k])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.value = { ...this.value, ...patch };
    for (const l of this.listeners) l();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}
