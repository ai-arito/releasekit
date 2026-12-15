import { Input } from "@service-arito/ui";
export function ManualCopy({ url }: { url: string }) {
  return <label className="field"><span className="field__hint">URL を選択してコピーしてください。</span>
    <Input className="input" aria-label="手動コピー用の固定 URL" value={url} readOnly onFocus={event => event.currentTarget.select()} />
  </label>;
}
