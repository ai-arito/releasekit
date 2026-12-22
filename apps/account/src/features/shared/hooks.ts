import { useToast } from "../../context/toast-context";
import { copyText } from "./clipboard";
import { useCallback, useEffect, useState } from "react";

export function useDisclosure() {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const onClose = useCallback(() => setOpen(false), []);
  return { open, show, onClose, props: { open, onClose } };
}

export function useMediaQuery(query: string, serverMatch = true) {
  const [matches, setMatches] = useState(() => typeof window === "undefined" ? serverMatch : window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia(query);
    const sync = () => setMatches(media.matches);
    media.addEventListener("change", sync);
    sync();
    return () => media.removeEventListener("change", sync);
  }, [query]);
  return matches;
}

export function useCopyWithToast() {
  const { showToast } = useToast();
  return async (label: string, text: string) => {
    const copied = await copyText(text);
    if (copied) showToast(`${label}をコピーしました`);
    else showToast("コピーできませんでした", "danger");
    return copied;
  };
}
