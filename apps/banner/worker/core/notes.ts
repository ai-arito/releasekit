import {
  NOTE_BODY_MAX_LENGTH,
  getNote as coreGetNote,
  normalizeNoteBody,
  saveNote as coreSaveNote,
  type Note,
  type NoteLocation,
  type NoteWriteInput,
} from "@service-arito/banner-core/worker";
import type { BannerAuthorizationContext, Bindings } from "../types";
import { createBannerWorkerRuntime } from "./runtime";

export { NOTE_BODY_MAX_LENGTH, normalizeNoteBody, type Note, type NoteLocation, type NoteWriteInput };

export function getNote(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  location: NoteLocation,
): Promise<Note | null> {
  return coreGetNote(createBannerWorkerRuntime(env), authorization, location);
}

export function saveNote(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  location: NoteLocation,
  input: NoteWriteInput,
): Promise<Note | null> {
  return coreSaveNote(createBannerWorkerRuntime(env), authorization, location, input);
}
