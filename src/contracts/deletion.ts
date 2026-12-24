// Why a conversation cannot be deleted now. Work is never stopped for it.
export type Blocked = "active" | "uncertain" | "rotating" | "busy";

// What a client shows before the user confirms. It comes from local records.
export type DeletionPreview = {
  subjectId: string;
  title: string;
  cwd: string;
  blocked?: Blocked;
  // Messages, questions and quota waits that end without an answer.
  waiting: number;
  // Managed checkouts that stay because they hold work of their own.
  worktrees: { path: string; branch: string }[];
  // Return it to confirm exactly this preview.
  stamp: string;
};
