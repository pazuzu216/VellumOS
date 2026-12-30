export interface CardDeck {
  id: string;
  min: number;
  max: number;
  pids: number[];
}

function clampCardIndex(deck: CardDeck, card: number): number | null {
  if (card < deck.min || card > deck.max) {
    return null;
  }
  return card - deck.min;
}

export class CardService {
  private readonly decks = new Map<string, CardDeck>();

  createDeck(id: string, min: number, max: number): void {
    if (max < min) {
      this.decks.delete(id);
      return;
    }

    const size = max - min + 1;
    const deck: CardDeck = {
      id,
      min,
      max,
      pids: Array(size).fill(-1),
    };
    this.decks.set(id, deck);
  }

  private requireDeck(id: string): CardDeck {
    const deck = this.decks.get(id);
    if (!deck) {
      throw new Error(`Deck '${id}' not found`);
    }
    return deck;
  }

  getMin(id: string): number {
    return this.decks.get(id)?.min ?? 0;
  }

  getMax(id: string): number {
    return this.decks.get(id)?.max ?? 0;
  }

  cntPulled(id: string): number {
    const deck = this.decks.get(id);
    if (!deck) {
      return -1;
    }
    let remaining = 0;
    for (const pid of deck.pids) {
      if (pid === -1) {
        remaining += 1;
      }
    }
    return remaining;
  }

  pull(id: string, nr: number, pid: number): number {
    const deck = this.requireDeck(id);
    if (nr < 0) nr = 0;

    let availableIndex = 0;
    for (let idx = 0; idx < deck.pids.length; idx += 1) {
      if (deck.pids[idx] !== -1) {
        continue;
      }
      if (availableIndex === nr) {
        deck.pids[idx] = pid;
        return deck.min + idx;
      }
      availableIndex += 1;
    }

    return deck.min - 1;
  }

  push(id: string, card: number): void {
    const deck = this.requireDeck(id);
    const localIndex = clampCardIndex(deck, card);
    if (localIndex === null) return;
    deck.pids[localIndex] = -1;
  }

  switch(id: string, card1: number, card2: number): void {
    const deck = this.requireDeck(id);
    const idx1 = clampCardIndex(deck, card1);
    const idx2 = clampCardIndex(deck, card2);
    if (idx1 === null || idx2 === null) return;

    const tmp = deck.pids[idx1];
    deck.pids[idx1] = deck.pids[idx2];
    deck.pids[idx2] = tmp;
  }

  list(id?: string): string[] | number[] {
    if (!id) {
      return Array.from(this.decks.keys()).sort();
    }
    const deck = this.requireDeck(id);
    return [...deck.pids];
  }
}
