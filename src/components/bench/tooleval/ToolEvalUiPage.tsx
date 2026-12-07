import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SparkSnapshot } from "../../../api/types";
import { openToolEvalUi } from "../../../api/client";
import "../../../styles/tooleval.css";
import { useToolEvalInstall } from "./hooks";
import { Notice } from "./parts";

/** The tool-eval-bench workbench, proxied from this Spark and framed under Tool Eval Bench. */
export function ToolEvalUiPage({ spark }: { spark: SparkSnapshot | null }) {
  const { t } = useTranslation("benchmarks");
  if (!spark) return <p className="te-empty te-empty--big">{t("page.noSparks")}</p>;
  return <ToolEvalUi key={spark.id} sparkId={spark.id} />;
}

function ToolEvalUi({ sparkId }: { sparkId: string }) {
  const { t } = useTranslation("benchmarks");
  const [prefix, setPrefix] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(true);

  const open = useCallback(async () => {
    setOpening(true);
    setError(null);
    try {
      const got = await openToolEvalUi(sparkId);
      setPrefix(got.prefix);
    } catch (err) {
      setPrefix(null);
      setError(err instanceof Error ? err.message : t("page.uiFailed"));
    } finally {
      setOpening(false);
    }
  }, [sparkId, t]);

  const install = useToolEvalInstall(sparkId, () => {
    void open();
  });

  useEffect(() => {
    void open();
  }, [open]);

  return (
    <div className="te-ui">
      {install.error ? <Notice tone="bad">{install.error}</Notice> : null}
      {error ? (
        <Notice
          tone="bad"
          title={t("page.uiFailed")}
          actions={
            <>
              <button type="button" className="btn btn--primary" onClick={() => void install.start([], true)} disabled={install.job?.status === "running"}>
                {t("page.uiInstall")}
              </button>
              <button type="button" className="btn" onClick={() => void open()}>{t("page.uiRetry")}</button>
            </>
          }
        >
          {error}
        </Notice>
      ) : null}
      {opening && !prefix ? <p className="te-faint">{t("page.uiLoading")}</p> : null}
      {prefix ? <iframe className="te-ui__frame" title={t("page.uiFrame")} src={`${prefix}/`} /> : null}
    </div>
  );
}
