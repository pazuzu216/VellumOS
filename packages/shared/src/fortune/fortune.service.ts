export class FortuneStore {
  private readonly store = new Map<string, number>();

  get(name: string): number {
    // Default to 1 FP for new users (B5 behavior)
    return this.store.get(name) ?? 1;
  }

  set(name: string, value: number): void {
    this.store.set(name, Math.max(0, value));
  }

  adjust(name: string, delta: number): number {
    const current = this.get(name);
    const next = Math.max(0, current + delta);
    this.store.set(name, next);
    return next;
  }

  entries(): Array<[string, number]> {
    return Array.from(this.store.entries());
  }
}
