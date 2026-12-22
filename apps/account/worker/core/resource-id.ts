import { z } from "zod";
import { ApiError } from "./http";

const resourceErrors = {
  work: ["WORK_NOT_FOUND", "作品"],
  circle: ["CIRCLE_NOT_FOUND", "サークル"],
  banner: ["BANNER_NOT_FOUND", "バナー"],
  link: ["LINK_NOT_FOUND", "リンク"],
  issue: ["ISSUE_NOT_FOUND", "エラー"],
  feedback: ["FEEDBACK_NOT_FOUND", "フィードバック"],
  project: ["PROJECT_NOT_FOUND", "作品"],
} as const;

const uuid = z.uuid();

export function resourceId(kind: keyof typeof resourceErrors, value: unknown): string {
  const parsed = uuid.safeParse(value);
  if (parsed.success) return parsed.data;
  const [code, label] = resourceErrors[kind];
  throw new ApiError(404, code, label + "が見つかりません。");
}
