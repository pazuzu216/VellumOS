export class StacBuffer<T> {
  private readonly queue: T[] = [];
  private head = 0;

  push(value: T): void {
    this.queue.push(value);
  }

  pop(): T | undefined {
    if (this.head >= this.queue.length) {
      return undefined;
    }
    const value = this.queue[this.head];
    this.head += 1;
    this.compactIfNeeded();
    return value;
  }

  clear(): void {
    this.queue.length = 0;
    this.head = 0;
  }

  get size(): number {
    return this.queue.length - this.head;
  }

  private compactIfNeeded(): void {
    if (this.head < 1024) {
      return;
    }
    if (this.head * 2 < this.queue.length) {
      return;
    }
    this.queue.splice(0, this.head);
    this.head = 0;
  }
}
