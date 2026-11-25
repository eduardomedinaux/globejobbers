import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/supabase-server";
import { getActiveMarketProfile } from "@/lib/market-profile";
import { getActiveDocument } from "@/lib/user-documents";
import { fetchPage } from "@/lib/job-source";
import {
  buildStoreJobs,
  getStoreJobsByRole,
  isAggregatorApplyUrl,
  latestCollectionAt,
  resolveRoleQuery,
  upsertStoreJobs,
  type StoreJob,
} from "@/lib/jobs-store";
import { computeJobMatchLite, type JobMatchLite } from "@/lib/job-match-lite";

// Aba "Vagas pro seu alvo" (decisão 05/nov): lê o estoque central pelo
// cargo-alvo do usuário. SEM gate de uso de propósito — ver vaga é o motivo
// de voltar todo dia; as AÇÕES (CV Tailor, Interview Prep) é que consomem
// uso, como hoje. O match aproximado é determinístico (custo zero).

export const dynamic = "force-dynamic";

/** Coleta on-demand no máximo a cada 24h por cargo (compartilhada). */
const ON_DEMAND_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000;

interface JobsResponseItem {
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

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Sessão expirada. Faça login de novo." }, { status: 401 });
  }

  const profile = await getActiveMarketProfile(user.id);
  if (!profile) {
    // Sem alvo definido não há "suas" vagas — a UI leva pro Meu Alvo.
    return NextResponse.json({ needsTarget: true, jobs: [] });
  }

  const roleQuery = resolveRoleQuery(profile.targetRole);

  // Coleta on-demand (1 requisição, "week") quando o corpus do cargo está
  // frio: cargo custom que o cron não cobre, ou primeiro acesso antes do
  // primeiro run. Falha não derruba a aba — mostra o que houver.
  let refreshed = false;
  try {
    const latest = await latestCollectionAt(roleQuery);
    const stale = !latest || Date.now() - new Date(latest).getTime() > ON_DEMAND_MIN_INTERVAL_MS;
    const apiKey = process.env.JSEARCH_KEY;
    if (stale && apiKey) {
      const raw = await fetchPage(apiKey, roleQuery, "us", 1, true, "week");
      const stored = await upsertStoreJobs(buildStoreJobs([{ query: roleQuery, jobs: raw }]));
      refreshed = stored > 0;
    }
  } catch (error) {
    console.error("JOBS_TAB_ON_DEMAND_FAILED", { roleQuery, error: String(error) });
  }

  let store: StoreJob[] = [];
  try {
    store = await getStoreJobsByRole(roleQuery, { days: 14, limit: 40 });
  } catch (error) {
    console.error("JOBS_TAB_READ_FAILED", { roleQuery, error: String(error) });
    return NextResponse.json(
      { error: "Não foi possível carregar as vagas agora. Tente de novo em instantes." },
      { status: 502 },
    );
  }

  // Perfil salvo (CV preferido, senão LinkedIn) alimenta o match aproximado.
  const doc =
    (await getActiveDocument(user.id, "cv")) ??
    (await getActiveDocument(user.id, "linkedin_pdf"));
  const profileText = doc?.content ?? null;

  const jobs: JobsResponseItem[] = store.map((j) => ({
    jobId: j.jobId,
    title: j.title,
    company: j.company,
    salaryMin: j.salaryMin,
    salaryMax: j.salaryMax,
    salaryCurrency: j.salaryCurrency,
    salaryPeriod: j.salaryPeriod,
    remoteScope: j.remoteScope,
    applyUrl: j.applyUrl,
    source: j.source,
    postedAt: j.postedAt,
    aggregatorLink: isAggregatorApplyUrl(j.applyUrl),
    match: computeJobMatchLite(j.description, profileText, profile.keywords),
  }));

  // Ranking: link direto antes de agregador; dentro do grupo, mais recente
  // primeiro. (Match NÃO ordena — número aproximado guia, não manda.)
  jobs.sort((a, b) => {
    if (a.aggregatorLink !== b.aggregatorLink) return a.aggregatorLink ? 1 : -1;
    return (b.postedAt ?? "").localeCompare(a.postedAt ?? "");
  });

  return NextResponse.json({
    targetRole: profile.targetRole,
    roleQuery,
    refreshed,
    hasProfileDoc: profileText !== null,
    jobs,
  });
}
