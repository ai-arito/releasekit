import { ACCOUNT_ORIGIN } from "../../shared/services";
import { normalizeHeadingSlug } from "./markdown";
export const ACCOUNT_MCP_URL = `${ACCOUNT_ORIGIN}/mcp`;

export const CODEX_MCP_SETUP_GUIDE_URL = `${ACCOUNT_ORIGIN}/docs/integrations/codex-mcp.md`;

export const CODEX_MCP_SETUP_PROMPT = `次の手順書を読み、記載された手順だけに従ってReleaseKitのRemote MCPをこのCodexへ設定し、接続確認まで進めてください。OAuth認証は同時に複数開始せず、開始済みなら完了を待ってください：${CODEX_MCP_SETUP_GUIDE_URL}`;

export const CLAUDE_CODE_MCP_COMMAND = `claude mcp add --transport http arito ${ACCOUNT_MCP_URL}`;

export const INTEGRATION_DOCS_PATH = "/docs/integrations";

export function integrationDocsSection(heading: string): string {
  return `${INTEGRATION_DOCS_PATH}#${encodeURIComponent(normalizeHeadingSlug(heading))}`;
}
