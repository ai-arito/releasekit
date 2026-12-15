import { Button } from "./primitives.js";

export function PageControls({ offset, total, pageSize, disabled, onChange }: {
  offset: number;
  total: number;
  pageSize: number;
  disabled?: boolean;
  onChange: (offset: number) => void;
}) {
  if (total <= pageSize) return null;
  return (
    <div className="list-pager">
      <Button variant="secondary" size="sm" disabled={disabled || !offset} onClick={() => onChange(offset - pageSize)} aria-label="前のページ">前へ</Button>
      <span className="num" role="status">{offset + 1}–{Math.min(offset + pageSize, total)} / {total}</span>
      <Button variant="secondary" size="sm" disabled={disabled || offset + pageSize >= total} onClick={() => onChange(offset + pageSize)} aria-label="次のページ">次へ</Button>
    </div>
  );
}
