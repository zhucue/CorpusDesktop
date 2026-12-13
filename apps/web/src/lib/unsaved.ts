import type { QueryClient } from "@tanstack/react-query";

/*
 * Changes that show at once and are saved after that, a queue for each place they are made in. They outlive its page:
 * the tab asks before it closes while there are any, and one that fails later is told of wherever the user is by then
 * (components/global/Unsaved).
 */

export interface Queue {
  user: string | undefined;
  all: () => readonly unknown[];
  lost: () => Lost | null;
}

/** What could not be saved in a place that is not on the screen: its name, how many, and the way back. */
export interface Lost {
  key: string;
  name: string;
  count: number;
  to: string;
}

interface Book {
  queues: Map<string, Queue>;
  tell: (lost: Lost) => void;
}
const books = new WeakMap<QueryClient, Book>();

export function unsavedIn(qc: QueryClient): Book {
  let book = books.get(qc);
  if (!book) books.set(qc, (book = { queues: new Map(), tell: () => {} }));
  return book;
}
