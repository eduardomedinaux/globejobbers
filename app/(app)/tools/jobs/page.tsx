"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Crosshair, FileText, Mic, RefreshCw } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { track } from "@/lib/analytics";
import { cn } from "@/lib/utils";
import type { JobMatchLite } from "@/lib/job-match-lite";

// Aba "Vagas pro seu alvo" (decisão 05/nov). Ver vaga é grátis e ilimitado
// — é o motivo de voltar todo dia. As AÇÕES (adaptar CV, treinar
// entrevista) levam pras ferramentas, que consomem uso como sempre.
// Princípio das duas portas: tudo aqui também funciona colando link/texto
// direto nas ferramentas — esta aba só encurta o caminho.

interface JobItem {
  jobId: string;
  title: string;
  company: string;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  remoteScope: string;
  applyUrl: string;
  source: string;
  postedAt: string | null;
  aggregatorLink: boolean;
  match: JobMatchLite | null;
}

interface JobsResponse {
  needsTarget?: boolean;
  targetRole?: string;
  hasProfileDoc?: boolean;
  jobs: JobItem[];
  error?: string;
}

// Local (client-safe) — mesma formatação do story (lib/jobs-daily.ts é
// server-only por causa do supabase admin, então não dá pra importar).
function formatSalary(j: JobItem): string | null {
  const { salaryMin: min, salaryMax: max } = j;
  if (min === null && max === null) return null;
  const cur = j.salaryCurrency === "USD" || !j.salaryCurrency ? "US$" : j.salaryCurrency;
  const period =
    j.salaryPeriod === "YEAR" ? "/ano" : j.salaryPeriod === "MONTH" ? "/mês" : j.salaryPeriod === "HOUR" ? "/h" : "";
  const fmt = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)} mil` : `${Math.round(n)}`);
  if (min !== null && max !== null && Math.round(min) !== Math.round(max)) {
    if (min >= 1000 && max >= 1000)
      return `${cur} ${Math.round(min / 1000)}–${Math.round(max / 1000)} mil${period}`;
    return `${cur} ${fmt(min)}–${fmt(max)}${period}`;
  }
  return `${cur} ${fmt((min ?? max) as number)}${period}`;
}

const SCOPE_COUNTRY_LABELS: Record<string, string> = {
  US: "EUA",
  CA: "Canadá",
  GB: "Reino Unido",
  BR: "Brasil",
  MX: "México",
  DE: "Alemanha",
  ES: "Espanha",
  PT: "Portugal",
};

// Mesma régua do story (lib/jobs-daily.ts): "Worldwide" só quando a vaga
// declara; país ausente na fonte = "local não informado" (27/nov).
function formatScope(scope: string): string {
  if (scope === "worldwide") return "Remoto · Worldwide";
  if (scope === "latam") return "Remoto · LATAM";
  if (scope === "unspecified") return "Remoto · local não informado";
  return `Remoto · ${SCOPE_COUNTRY_LABELS[scope] ?? scope}`;
}

function relativeDay(postedAt: string | null): string | null {
  if (!postedAt) return null;
  const days = Math.floor((Date.now() - new Date(postedAt).getTime()) / 86_400_000);
  if (Number.isNaN(days) || days < 0) return null;
  if (days === 0) return "hoje";
  if (days === 1) return "ontem";
  return `há ${days} dias`;
}

function MatchBadge({ match, hasProfileDoc }: { match: JobMatchLite | null; hasProfileDoc: boolean }) {
  if (!match) {
    return (
      <span
        title={
          hasProfileDoc
            ? "Sem base suficiente pra um número honesto nesta vaga."
            : "Envie seu perfil (PDF do LinkedIn ou CV) numa das ferramentas pra ver seu match."
        }
        className="shrink-0 rounded-full bg-[#F4F4F0] px-2.5 py-1 text-[12px] font-semibold text-[#A0A09B]"
      >
        match —
      </span>
    );
  }
  const tone =
    match.percent >= 70
      ? "bg-[#EAF1EF] text-[#0F4D4A]"
      : match.percent >= 40
        ? "bg-[#FBF6E9] text-[#7A6428]"
        : "bg-[#F4F4F0] text-[#6E6E72]";
  return (
    <span
      title={`Aproximado, por palavras-chave do seu alvo. No seu perfil: ${match.evidenced.join(", ") || "—"}. Faltando: ${match.missing.join(", ") || "—"}.`}
      className={cn("shrink-0 rounded-full px-2.5 py-1 text-[12px] font-semibold", tone)}
    >
      ≈ {match.percent}% match
    </span>
  );
}

export default function JobsPage() {
  const [data, setData] = useState<JobsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    track("jobs_viewed");
    fetch("/api/jobs")
      .then(async (res) => {
        const body = (await res.json()) as JobsResponse;
        if (!res.ok) throw new Error(body.error ?? "Não foi possível carregar as vagas.");
        setData(body);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Erro inesperado."));
  }, []);

  return (
    <div className="mx-auto flex max-w-[720px] flex-col gap-6">
      <div>
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#161618]">
          Vagas pro seu alvo
        </h1>
        <p className="mt-1 text-[14.5px] text-[#6E6E72]">
          {data?.targetRole ? (
            <>
              Vagas remotas recentes de <strong className="text-[#1B1B1E]">{data.targetRole}</strong>{" "}
              — com link original e seu match aproximado.{" "}
              <Link
                href="/tools/market-intel?tab=alvo"
                className="font-medium text-[#0F4D4A] underline-offset-2 hover:underline"
              >
                Editar alvo
              </Link>
            </>
          ) : (
            "Vagas remotas recentes do seu cargo-alvo, com link original e seu match aproximado."
          )}
        </p>
      </div>

      {/* Loading */}
      {!data && !error && (
        <div className="flex flex-col gap-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-[120px] w-full rounded-2xl" />
          ))}
        </div>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}

      {/* Sem alvo definido */}
      {data?.needsTarget && (
        <div className="flex flex-col items-start gap-3 rounded-2xl border border-[#EAEAE4] bg-white p-6 shadow-[0_1px_2px_rgba(20,20,20,0.03)]">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#EAF1EF]">
            <Crosshair className="h-5 w-5 text-[#0F4D4A]" />
          </div>
          <p className="text-[15px] font-semibold text-[#1B1B1E]">
            Primeiro, defina seu alvo
          </p>
          <p className="text-[13.5px] leading-[1.55] text-[#6E6E72]">
            As vagas desta aba vêm do SEU cargo-alvo. Cole as vagas que você
            quer no Market Intelligence › Meu Alvo e volte aqui.
          </p>
          <Link
            href="/tools/market-intel?tab=alvo"
            className="rounded-xl bg-[#0F4D4A] px-4 py-2.5 text-[14px] font-semibold text-[#FBFEFD] transition-colors hover:bg-[#0B3F3C]"
          >
            Definir meu alvo
          </Link>
        </div>
      )}

      {/* Alvo ok, corpus vazio */}
      {data && !data.needsTarget && data.jobs.length === 0 && (
        <div className="flex flex-col items-start gap-2 rounded-2xl border border-[#EAEAE4] bg-white p-6 shadow-[0_1px_2px_rgba(20,20,20,0.03)]">
          <RefreshCw className="h-5 w-5 text-[#8A8A85]" />
          <p className="text-[14px] leading-[1.55] text-[#6E6E72]">
            Ainda não temos vagas coletadas pro seu cargo — a coleta roda todo
            dia de manhã. Volta mais tarde (ou amanhã) que a lista enche.
          </p>
        </div>
      )}

      {/* Aviso: sem documento salvo = sem match */}
      {data && !data.needsTarget && data.jobs.length > 0 && data.hasProfileDoc === false && (
        <p className="rounded-xl bg-[#FBF6E9] px-4 py-3 text-[13px] leading-[1.5] text-[#7A6428]">
          Pra ver seu match aproximado em cada vaga, envie seu perfil uma vez
          (PDF do LinkedIn no Review, ou CV no CV Tailor) — ele fica salvo.
        </p>
      )}

      {/* Lista */}
      {data && data.jobs.length > 0 && (
        <div className="flex flex-col gap-3">
          {data.jobs.map((job) => {
            const salary = formatSalary(job);
            const when = relativeDay(job.postedAt);
            return (
              <div
                key={job.jobId}
                className="rounded-2xl border border-[#EAEAE4] bg-white p-5 shadow-[0_1px_2px_rgba(20,20,20,0.03)]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[15.5px] font-semibold leading-[1.3] text-[#1B1B1E]">
                      {job.title}
                    </p>
                    <p className="mt-0.5 truncate text-[13.5px] text-[#6E6E72]">
                      {job.company}
                      {when ? ` · ${when}` : ""}
                    </p>
                  </div>
                  <MatchBadge match={job.match} hasProfileDoc={data.hasProfileDoc !== false} />
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {salary && (
                    <span className="rounded-full bg-[#EAF1EF] px-2.5 py-1 text-[12px] font-semibold text-[#0F4D4A]">
                      {salary}
                    </span>
                  )}
                  <span className="rounded-full bg-[#F4F4F0] px-2.5 py-1 text-[12px] font-medium text-[#6E6E72]">
                    {formatScope(job.remoteScope)}
                  </span>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#F0F0EA] pt-3.5">
                  <Link
                    href={`/tools/cv-tailor?job=${encodeURIComponent(job.jobId)}`}
                    onClick={() => track("jobs_adapt_cv_clicked", { jobId: job.jobId })}
                    className="flex items-center gap-1.5 rounded-lg bg-[#0F4D4A] px-3 py-2 text-[13px] font-semibold text-[#FBFEFD] transition-colors hover:bg-[#0B3F3C]"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Adaptar meu CV
                  </Link>
                  <Link
                    href={`/tools/interview-prep?job=${encodeURIComponent(job.jobId)}`}
                    onClick={() => track("jobs_interview_clicked", { jobId: job.jobId })}
                    className="flex items-center gap-1.5 rounded-lg border border-[#E2E2DC] px-3 py-2 text-[13px] font-medium text-[#3F3F43] transition-colors hover:bg-[#FAFAF8]"
                  >
                    <Mic className="h-3.5 w-3.5" />
                    Treinar entrevista
                  </Link>
                  <a
                    href={job.applyUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => track("jobs_apply_link_clicked", { jobId: job.jobId, from: "jobs_card" })}
                    // Ação terciária (27/nov): link sublinhado, sempre visível.
                    // Vira primária só depois do CV adaptado (no CV Tailor).
                    className="ml-auto flex items-center gap-1 text-[13px] font-medium text-[#6E6E72] underline underline-offset-2 transition-colors hover:text-[#0F4D4A]"
                  >
                    Ver vaga original
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {data && data.jobs.length > 0 && (
        <p className="text-[12.5px] leading-[1.55] text-[#A0A09B]">
          ≈ Match aproximado, por palavras-chave do seu alvo cruzadas com seu
          perfil salvo — serve de bússola, não de veredito. O match real,
          auditável requisito por requisito, sai no CV Tailor. Vagas vêm de
          busca pública. &ldquo;Worldwide&rdquo; só aparece quando a própria vaga
          diz que é aberta pro mundo; vaga remota nos EUA costuma exigir
          autorização de trabalho americana, mesmo sem dizer. Sempre confira
          na página original.
        </p>
      )}
    </div>
  );
}
