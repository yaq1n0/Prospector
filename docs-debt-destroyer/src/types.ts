export type Kind = "comment" | "md";
export type Verdict = "keep" | "delete" | "summarize";

/** One piece of prose: a comment (adjacent own-line `//` comments merged) or a markdown section. */
export interface Item {
  id: string;
  file: string;
  kind: Kind;
  /** Byte offsets into the file's text (JS string indices). */
  start: number;
  end: number;
  line: number;
  text: string;
  /** Code after a comment, for the judge; empty for markdown. */
  context: string;
  /** Narration ("previously", "refactored", ...): deleted without asking the judge. */
  narration: boolean;
}

export interface Judgement {
  id: string;
  file: string;
  line: number;
  verdict: Verdict;
  summary?: string;
  why?: string;
  /** Each vote (screening and confirming models), for flip and disagreement analysis. */
  votes: Verdict[];
  cost: number;
  error?: string;
}
