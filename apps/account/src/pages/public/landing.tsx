import "../../styles/landing.css";
import { Heading } from "@astryxdesign/core/Heading";
import { ArrowRight } from "@phosphor-icons/react";
import { getService, pageTitle } from "@service-arito/brand";
import { buttonClass, ServiceGlyph } from "@service-arito/ui";
import { useLayoutEffect, useState } from "react";
import { Link } from "react-router-dom";
import { LandingLayout } from "../../components/landing-layout";
import { LandingFaqList } from "../../components/landing-faq";
import { LandingCallToAction } from "../../components/landing-story-ui";
import { QrMatrix } from "../../components/service-demos";
import { ROOT_FAQ } from "../../lib/creator-stories";
import { STATUS_PAGE_URL } from "./legal-documents";

function VillagePreview() {
  const [accept, setAccept] = useState(true);
  return (
    <div className="lp-village">
      <div className="lp-village__scene">
        <svg viewBox="0 0 180 52" aria-hidden="true" shapeRendering="crispEdges">
          <defs>
            <path id="pine" d="M0 0h2v4h2v4h2v3H4v2h3v4h2v3H2v4H0v-4h-7v-3h2v-4h3v-2h-2V8h2V4h2Z" />
            <g id="hut">
              <path d="M0 12h3V9h3V6h3V3h3V0h4v3h3v3h3V2h3v7h1v3h3v3h-3v11H3V15H0Z"/>
              <path fill="var(--surface-2)" d="M5 17h5v5H5zM19 17h5v5h-5zM13 19h3v7h-3zM12 10h4v3h-4zM3 14h23v1H3zM8 10h1v1H8zM19 10h1v1h-1z"/>
            </g>
          </defs>
          <circle cx="111" cy="12" r="8"/>
          <path opacity=".22" d="M0 20L20 6l19 14L61 4l40 26 35-17 15 9L180 2v50H0Z"/>
          <path opacity=".4" d="M0 29L42 15l29 16 22-12 24 11 42-17 21 14v25H0Z"/>
          {[4, 18, 30, 41, 64, 101, 137, 154, 172].map((x) => <use key={x} href="#pine" x={x} y={16 + x % 9} opacity=".6" />)}
          <path fill="var(--surface-2)" d="M0 39h42v-3h48v4h42v-2h48v14H0Z"/>
          <use href="#hut" x="45" y="16"/>
          <use href="#hut" x="76" y="10"/>
          <use href="#hut" x="107" y="17"/>
          <use href="#pine" x="25" y="25"/>
          <use href="#pine" x="148" y="26"/>
          <use href="#pine" x="161" y="21"/>
          <path d="M86 38h8v2h-8zm5 4h9v2h-9zm-6 5h10v2H85zM11 6h1v1h-1zm23 3h1v1h-1zm45-5h1v1h-1zm19 6h1v1h-1zm47-6h1v1h-1z"/>
        </svg>
        <div className="lp-dialog">
          <strong>村長「峠を越えていくのかい？」</strong>
          <div>
            {[true, false].map((choice) => (
              <button key={String(choice)} type="button" aria-pressed={choice === accept} onClick={() => setAccept(choice)}>
                {choice ? "はい" : "いいえ"}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="lp-record" aria-live="polite">
        <div><ServiceGlyph icon={getService("clip").icon} size={18} />エラー監視のデモ</div>
        <strong>{accept ? "雪原の村　イベント #12" : "雪原の村　イベント #18"}</strong>
        <span>{accept ? "村長と会話 → はい → 峠の地図の画像が見つかりません" : "村長と会話 → いいえ → 宿屋の画像が見つかりません"}</span>
      </div>
    </div>
  );
}

export function LandingPage() {
  useLayoutEffect(() => {
    document.title = pageTitle("account", "ゲームのエラー監視と公開後の運用");
    return () => {
      document.title = pageTitle("account");
    };
  }, []);

  return (
    <LandingLayout showServiceStrip>
      <section className="lp-hero lp-hero--split lp-cover" aria-labelledby="lp-title">
        <div className="lp-hero__copy">
          <Heading level={1} id="lp-title">
            ゲームが止まる<br />直前の操作を記録。
          </Heading>
          <p className="lp-hero__lead">
            「村長に話しかけたら動かない」。プレイヤーが選んだ答えと、エラーが起きた場所が手元に届きます。
          </p>
          <div className="lp-actions">
            <Link className={buttonClass({ variant: "primary", size: "lg" })} to="/register">
              無料で始める <ArrowRight size={18} aria-hidden="true" />
            </Link>
            <Link className={buttonClass({ variant: "ghost", size: "lg" })} to="/login">ログイン</Link>
          </div>
          <small>全機能無料。作品やメンバーが増えても料金はかかりません。</small>
        </div>
        <VillagePreview />
      </section>

      <section className="lp-section" aria-labelledby="lp-errors">
        <Heading level={2} id="lp-errors" className="lp-section__title">
          エラーの発生場所と直前30件の操作記録
        </Heading>
        <div className="lp-report">
          <div className="lp-report__bar">
            <strong><ServiceGlyph icon={getService("clip").icon} size={18} /> エラー監視</strong>
            <span>レポート例</span>
          </div>
          <div className="lp-report__body">
            <div>
              <p>RPGツクール MZ</p>
              <Heading level={3}>雪原の村 · イベント #12</Heading>
              <p>峠の地図の画像が読み込めず、会話の途中で停止しました</p>
              <p>プレイヤーのパソコン名や個人情報は、送信前に自動で伏せられます</p>
            </div>
            <div>
              <p>直前の操作（抜粋）</p>
              <ol start={28}>
                <li>村長と会話</li>
                <li>「はい」を選択</li>
                <li>峠の地図の画像が見つかりません</li>
              </ol>
              <strong>同じエラーを集約　10回 · 8端末</strong>
            </div>
          </div>
          <div className="lp-report__bar">
            <span>ティラノビルダー・ティラノスクリプト</span>
            <strong>第3章・氷の分岐シーンで停止</strong>
          </div>
        </div>
        <Link className="more-link" to="/clip">エラー監視の詳細 <ArrowRight /></Link>
      </section>

      <section className="lp-section" aria-labelledby="lp-tools">
        <Heading level={2} id="lp-tools" className="lp-section__title">同じアカウントで、告知から共同運営まで</Heading>
        <div className="lp-bento">
          <article className="lp-bento__wide">
            <Heading level={3}>印刷済みの QR の行き先を通常5分以内に変更</Heading>
            <div className="lp-swap">
              <QrMatrix />
              <div>
                <s>teaser.example.com/hoshi</s>
                <strong>→ shop.example.com/hoshi</strong>
                <p>印刷用 QR コードをそのまま保存</p>
              </div>
            </div>
            <Link className="more-link" to="/li1">リンクの詳細 <ArrowRight /></Link>
          </article>
          <article>
            <Heading level={3}>ゲーム本体を出し直さずに告知を切り替え</Heading>
            <div>
              <p>配信予約　12/20 〜 12/31</p>
              <strong>日本語　冬のセール</strong>
              <p>英語　Winter Sale</p>
            </div>
            <Link className="more-link" to="/banner">バナーの詳細 <ArrowRight /></Link>
          </article>
          <article>
            <Heading level={3}>1つの URL で最大20言語の更新履歴を公開</Heading>
            <div>
              <strong>v1.2.1　公開中</strong>
              <p>峠の地図を開くと止まる不具合を修正</p>
              <p>v1.2.2　12/21 公開予約</p>
            </div>
            <Link className="more-link" to="/logset">更新履歴の詳細 <ArrowRight /></Link>
          </article>
          <article className="lp-bento__wide">
            <Heading level={3}>作品ごとに編集権限を分けて共同運営</Heading>
            <p>1回のログインで全ツールを利用。個人で始めて、後からサークルにメンバーを招待できます。</p>
            <strong>担当作品ごとに、役割に応じた操作を許可</strong>
          </article>
        </div>
      </section>

      <section className="lp-section" aria-labelledby="lp-free">
        <Heading level={2} id="lp-free" className="lp-section__title">全機能を無料で使える理由</Heading>
        <div>
          <p>シンプルな仕組みで維持費を抑えているため、作品数やメンバー数にかかわらず全機能を無料で使えます。</p>
          <div className="lp-actions">
            <a className="link" href={STATUS_PAGE_URL}>稼働状況</a>
          </div>
        </div>
        <LandingFaqList items={ROOT_FAQ} />
      </section>

      <LandingCallToAction title="最初の作品を登録する" />
    </LandingLayout>
  );
}
