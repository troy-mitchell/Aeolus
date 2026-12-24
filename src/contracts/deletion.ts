// Why a conversation cannot be deleted now. Work is never stopped for it.
export type Blocked = "active" | "uncertain" | "rotating" | "busy";

type Sessions = {
  // Started by Aeolus. They go with the conversation.
  created: number;
  // Opened outside Aeolus and connected by the user. They stay by default.
  adopted: number;
  // Their client offers no deletion, so they stay.
  unsupported: number;
};

// What a client shows before the user confirms. It comes from local records.
export type DeletionPreview = {
  subjectId: string;
  title: string;
  cwd: string;
  blocked?: Blocked;
  // Messages, questions and quota waits that end without an answer.
  waiting: number;
  // Native sessions of all generations. `client` is the current one and
  // `clients` has the same counts for each client that has a session.
  sessions: Sessions & {
    client: string;
    clients: (Sessions & { client: string })[];
  };
  // Managed checkouts that stay because they hold work of their own.
  worktrees: { path: string; branch: string }[];
  // Return it to confirm exactly this preview.
  stamp: string;
};
