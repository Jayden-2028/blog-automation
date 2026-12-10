// job-write가 이번에 무엇으로 원고를 만들지(writer 3단계 §1-4). 순수 함수.
//
//   geminiWrite 없음(또는 요청 전 force 플래그만)  -> Claude 집필(writerSource=claude). **스위치가 꺼져 있으면 언제나 여기다.**
//   status=done + body                          -> G2 모드(제미나이 문장 + 형식 맞추기)
//   status=failed                               -> Claude 집필(claude-fallback:agy|review)
//   status=timeout                              -> Claude 집필(claude-fallback:timeout)
//   대기 중 + 시한 전                             -> 기다린다(건너뜀). 맥이 끝나면 job-write를 다시 깨운다.
//   대기 중 + 시한 넘김                           -> timeout으로 닫고 Claude 집필(시한 감시가 아직 못 닫은 경우)
// 메타 JSON 실패(claude-fallback:meta)는 G2 모드를 시도한 뒤 runWritingStage가 정한다.

import { GEMINI_WRITE_DEADLINE_MS } from "../../config/entWriter.js";
import { isGeminiWriteExpired, isGeminiWritePending, readGeminiWrite } from "./geminiWriteTypes.js";
import type { GeminiWrite, WriterSource } from "./geminiWriteTypes.js";

export type WriterPlan =
  | { mode: "claude"; source: WriterSource; markTimeout?: GeminiWrite }
  | { mode: "g2"; geminiWrite: GeminiWrite & { body: string; title: string } }
  | { mode: "wait"; reason: string };

export function decideWriterPlan(metadata: unknown, now: Date, deadlineMs = GEMINI_WRITE_DEADLINE_MS): WriterPlan {
  const gw = readGeminiWrite(metadata);
  if (!gw?.requestedAt) return { mode: "claude", source: "claude" };
  if (isGeminiWritePending(gw)) {
    if (!isGeminiWriteExpired(gw, now, deadlineMs)) {
      const minutes = Math.floor((now.getTime() - Date.parse(gw.requestedAt)) / 60000);
      return { mode: "wait", reason: `맥미니 제미나이 집필 대기 중(요청 뒤 ${minutes}분, 시한 ${Math.round(deadlineMs / 60000)}분) - 끝나면 맥이 job-write를 다시 깨운다` };
    }
    return {
      mode: "claude",
      source: "claude-fallback:timeout",
      markTimeout: { ...gw, status: "timeout", finishedAt: now.toISOString(), error: `요청 뒤 ${Math.round(deadlineMs / 60000)}분 안에 맥미니 결과가 없어 Claude 집필로 넘겼다(job-write가 판정)` },
    };
  }
  if (gw.status === "done" && typeof gw.body === "string" && gw.body.trim()) {
    return { mode: "g2", geminiWrite: { ...gw, body: gw.body, title: gw.title?.trim() || "" } };
  }
  if (gw.status === "timeout") return { mode: "claude", source: "claude-fallback:timeout" };
  if (gw.status === "failed" && gw.failure === "review") return { mode: "claude", source: "claude-fallback:review" };
  return { mode: "claude", source: "claude-fallback:agy" };
}
