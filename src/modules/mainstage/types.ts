import type { Question } from "../../contracts/question.ts";
export type { Exchange } from "../../core/db.ts";
export type Proposal =
  | {
      name: "manage_subject";
      operation: "rename" | "regenerate" | "archive" | "restore" | "delete";
      includeNative?: boolean;
      exchangeId: string;
      subjectId?: string;
      title?: string;
    }
  | { name: "find_sessions"; exchangeId: string; cwd: string; adapter?: string }
  | {
      name: "continue_adoption";
      exchangeId: string;
      clientClosed: boolean;
      work: "none" | "saved" | "current";
      taskText?: string;
    }
  | { name: "direct"; text: string }
  | {
      name: "dispatch_to_subject";
      exchangeId: string;
      subjectId?: string;
      cwd?: string;
      replyTo?: string;
      directoryAnswer?: boolean;
      newTopic?: { title: string; cwd?: string; sameProjectAs?: string };
      includePriorAnswer?: boolean;
      refs?: string[];
      pathReferences?: string[];
    }
  | {
      name: "answer_question";
      questionId?: string;
      exchangeId: string;
    }
  | {
      name: "clarify_target";
      exchangeId: string;
      field: "subject" | "dependency" | "project";
    }
  | ({ name: "ask_user"; exchangeId: string } & Question)
  | { name: "cancel_run"; exchangeId: string; subjectId: string }
  | { name: "subject_list" | "inbox_list" }
  | { name: "subject_status"; subjectId: string };
