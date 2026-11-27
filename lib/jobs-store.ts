import {
  normalize,
  normalizeTitle,
  sanitizeText,
  REPUBLISHER_NAMES,
  type JSearchJob,
} from "@/lib/job-source";
import { getSupabaseAdmin } from "@/lib/supabase";
import { normalize as normalizeTerm } from "@/lib/skills-plan";

// Estoque central de vagas (decisão 05/nov — claude/DECISAO-2026-11-05-
// VAGAS-NA-PLATAFORMA.md): UMA coleta, DOIS consumidores. O cron diário
// grava aqui TODAS as vagas limpas que coletar; a aba "Vagas pro seu
// alvo" e o Market Intelligence leem daqui. O story do Instagram continua
// sendo a view das 5 melhores (lib/jobs-daily.ts), usando ESTES mesmos
// filtros — este arquivo é a fonte única de verdade da limpeza.
//
// REGRA DE DADOS: a descrição fica guardada só pra alimentar MI e match
// (mesma lógica do source_jobs do market_profiles — texto público), com
// expurgo de 30 dias. Sempre exibimos o link ORIGINAL da vaga.

/** Janela de vida do estoque — expurgo roda junto com o cron. */
export const STORE_RETENTION_DAYS = 30;
const MAX_DESCRIPTION_CHARS = 12_000;

// Plataformas de gig/freela (decisão 10/out, 1º dry-run das Vagas do
// dia): vendemos emprego internacional estruturado — bico por hora em
// marketplace não sustenta a promessa. Nome do empregador E domínio.
const GIG_NAMES = new Set([
  "upwork",
  "fiverr",
  "freelancer",
  "peopleperhour",
  "guru",
  "contra",
  "workana",
  "truelancer",
  "toptal",
]);
const GIG_DOMAINS = [
  "upwork.com",
  "fiverr.com",
  "freelancer.com",
  "peopleperhour.com",
  "guru.com",
  "contra.com",
  "workana.com",
  "truelancer.com",
  "toptal.com",
];

export function isGigListing(company: string, applyUrl: string): boolean {
  if (GIG_NAMES.has(normalize(company))) return true;
  let host = "";
  try {
    host = new URL(applyUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  return GIG_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

/** Países que não fazem sentido pro público (fuso/visto). Vaga sem país = ok. */
const EXCLUDED_COUNTRIES = new Set([
  "in", "pk", "bd", "lk", "ph", "id", "my", "sg", "th", "vn", "cn", "hk", "tw",
  "jp", "kr", "au", "nz", "za", "ng", "ke", "eg", "ae", "sa", "il", "tr", "ru",
]);

// Restrição geográfica explícita no título (visto em produção 05/nov:
// "Remote (DC, MD, VA - Locals only)" entrou como worldwide). Público é
// BR/LATAM — vaga que se declara só pra residentes/cidadãos dos EUA não
// entra. Lista conservadora: só frases inequívocas, word-boundary.
const GEO_RESTRICTED_TITLE =
  /\b(locals? only|local candidates? only|us (?:citizens?|residents?) only|usa only|u\.s\.(?:a\.)? only|citizenship required|green card (?:holders? )?(?:only|required)|must (?:reside|live|be located) in)\b/i;

export function isGeoRestrictedTitle(title: string): boolean {
  return GEO_RESTRICTED_TITLE.test(title);
}

/**
 * Escopo do remoto. REGRA (27/nov, caso Komodo Health: "Fully-remote" com
 * localização "United States of America" aparecia como Worldwide):
 * "worldwide" só quando a vaga DIZ isso. País ausente na fonte não é
 * promessa de vaga global — vira "unspecified" ("local não informado").
 * "Anywhere" sozinho no JSearch é ambíguo (quase sempre remoto nos EUA),
 * então também não conta como global.
 */
export function deriveScope(j: JSearchJob): string {
  const loc = normalize((j.job_location ?? "").toString());
  const title = normalize((j.job_title ?? "").toString());
  const text = `${loc} ${title}`;
  if (/latam|latin america|américa latina|america latina/.test(text)) return "latam";
  // Na LOCALIZAÇÃO, "global" vale. No TÍTULO não: "Global Marketing
  // Manager" em Nova York descreve o escopo do cargo, não de quem pode
  // ser contratado. No título só contam frases inequívocas.
  if (/\b(worldwide|global|anywhere in the world)\b/.test(loc)) return "worldwide";
  if (/\b(worldwide|anywhere in the world|work from anywhere)\b/.test(title)) return "worldwide";
  const country = (j.job_country ?? "").toString().trim();
  if (country) return country.toUpperCase().slice(0, 2);
  return "unspecified";
}

/**
 * Semente do diretório de empresas (migração futura JSearch → ATS direto):
 * quando o apply_url já é de um ATS, guardamos "ats:slug". De graça, a
 * cada coleta, o diretório de "empresas que contratam remoto" cresce.
 */
export function extractAtsSlug(applyUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(applyUrl);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const first = url.pathname.split("/").filter(Boolean)[0] ?? "";
  if (!/^[a-z0-9][a-z0-9-_]{1,60}$/.test(first)) return null;
  if (host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io") {
    return `greenhouse:${first}`;
  }
  if (host === "jobs.lever.co") return `lever:${first}`;
  if (host === "jobs.ashbyhq.com") return `ashby:${first}`;
  return null;
}

/** Uma vaga do estoque. Superset do DailyJob do story (+ descrição etc.). */
export interface StoreJob {
  jobId: string;
  roleQuery: string;
  region: string;
  title: string;
  company: string;
  description: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  /** "worldwide" | "latam" | código do país (ex.: "US"). */
  remoteScope: string;
  applyUrl: string;
  source: string;
  atsSlug: string | null;
  postedAt: string | null;
}

/**
 * Validação + normalização de UMA vaga crua — a MESMA régua do story
 * (selectDailyJobs delega pra cá). Retorna null quando a vaga não passa.
 */
export function toStoreJob(j: JSearchJob, roleQuery: string, region: string): StoreJob | null {
  const title = sanitizeText((j.job_title ?? "").toString()).trim().slice(0, 120);
  const company = sanitizeText((j.employer_name ?? "").toString()).trim().slice(0, 80);
  const applyUrl = (j.job_apply_link ?? "").toString().trim();
  if (!title || !company || !/^https?:\/\//.test(applyUrl)) return null;
  if (j.job_is_remote !== true) return null;
  // Board republicador como "empresa" não serve — queremos o empregador
  // real. O padrão "... jobs" pega boards fora da lista.
  const companyNorm = normalize(company);
  if (REPUBLISHER_NAMES.has(companyNorm)) return null;
  // "... jobs" com fronteira de palavra + nomes colados ("QuickJobs",
  // visto em 25/nov na aba): board terminando em "jobs" não é empregador.
  if (/\bjobs\b/.test(companyNorm)) return null;
  if (/jobs$/.test(companyNorm.replace(/\s+/g, ""))) return null;
  if (isGigListing(company, applyUrl)) return null;
  // "Remote, mas só pra quem mora lá" não serve pro nosso público.
  if (isGeoRestrictedTitle(title)) return null;
  const country = (j.job_country ?? "").toString().toLowerCase();
  if (country && EXCLUDED_COUNTRIES.has(country)) return null;

  const jobId =
    (j.job_id ?? "").toString().trim() || `${normalize(company)}|${normalizeTitle(title)}`;
  const description = sanitizeText((j.job_description ?? "").toString())
    .trim()
    .slice(0, MAX_DESCRIPTION_CHARS);

  return {
    jobId: jobId.slice(0, 200),
    roleQuery,
    region,
    title,
    company,
    description: description.length > 0 ? description : null,
    salaryMin: typeof j.job_min_salary === "number" ? j.job_min_salary : null,
    salaryMax: typeof j.job_max_salary === "number" ? j.job_max_salary : null,
    salaryCurrency: j.job_salary_currency
      ? j.job_salary_currency.toString().toUpperCase().slice(0, 3)
      : null,
    salaryPeriod: j.job_salary_period
      ? j.job_salary_period.toString().toUpperCase().slice(0, 10)
      : null,
    remoteScope: deriveScope(j),
    applyUrl: applyUrl.slice(0, 500),
    source: sanitizeText((j.job_publisher ?? "").toString()).slice(0, 80),
    atsSlug: extractAtsSlug(applyUrl),
    postedAt: j.job_posted_at_datetime_utc ? j.job_posted_at_datetime_utc.toString() : null,
  };
}

/** Lote cru (tagueado por cargo da busca) → vagas válidas, dedupadas. */
export function buildStoreJobs(
  tagged: { query: string; region?: string; jobs: JSearchJob[] }[],
): StoreJob[] {
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const out: StoreJob[] = [];
  for (const batch of tagged) {
    for (const raw of batch.jobs) {
      const job = toStoreJob(raw, batch.query, batch.region ?? "us");
      if (!job) continue;
      const key = `${normalize(job.company)}|${normalizeTitle(job.title)}`;
      if (seenIds.has(job.jobId) || seenKeys.has(key)) continue;
      seenIds.add(job.jobId);
      seenKeys.add(key);
      out.push(job);
    }
  }
  return out;
}

/**
 * Grava no estoque (upsert por job_id: vaga recoletada ganha collected_at
 * novo e descrição atualizada). Falha NÃO derruba o chamador — o story do
 * dia vale mais que o estoque; loga pra recuperação.
 */
export async function upsertStoreJobs(jobs: StoreJob[]): Promise<number> {
  if (jobs.length === 0) return 0;
  const supabase = getSupabaseAdmin();
  const rows = jobs.map((j) => ({
    job_id: j.jobId,
    role_query: j.roleQuery,
    region: j.region,
    title: j.title,
    company: j.company,
    description: j.description,
    salary_min: j.salaryMin,
    salary_max: j.salaryMax,
    salary_currency: j.salaryCurrency,
    salary_period: j.salaryPeriod,
    remote_scope: j.remoteScope,
    apply_url: j.applyUrl,
    source: j.source,
    ats_slug: j.atsSlug,
    posted_at: j.postedAt,
    collected_at: new Date().toISOString(),
  }));
  const { error } = await supabase.from("jobs").upsert(rows, { onConflict: "job_id" });
  if (error) {
    console.error("JOBS_STORE_UPSERT_FAILED", { count: rows.length, error: error.message });
    return 0;
  }
  return rows.length;
}

/** Expurgo: vagas coletadas há mais de STORE_RETENTION_DAYS saem. */
export async function purgeOldStoreJobs(): Promise<void> {
  const supabase = getSupabaseAdmin();
  const cutoff = new Date(Date.now() - STORE_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { error } = await supabase.from("jobs").delete().lt("collected_at", cutoff);
  if (error) console.error("JOBS_STORE_PURGE_FAILED", { error: error.message });
}

// --- Leitura do estoque (aba "Vagas pro seu alvo" + MI) ---

/** Links de aplicação de agregador (cadastro no meio do caminho). Não
 * excluem a vaga — penalizam o ranking quando há alternativa direta. */
export const AGGREGATOR_APPLY_DOMAINS = [
  "jobgether.com",
  "flexjobs.com",
  "theladders.com",
  "bebee.com",
  "lensa.com",
  "jobright.ai",
  "dailyremote.com",
  "talent.com",
  "jooble.org",
  "adzuna.com",
];

export function isAggregatorApplyUrl(applyUrl: string): boolean {
  let host = "";
  try {
    host = new URL(applyUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  return AGGREGATOR_APPLY_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

function rowToStoreJob(r: Record<string, unknown>): StoreJob {
  return {
    jobId: r.job_id as string,
    roleQuery: r.role_query as string,
    region: r.region as string,
    title: r.title as string,
    company: r.company as string,
    description: (r.description as string | null) ?? null,
    salaryMin: (r.salary_min as number | null) ?? null,
    salaryMax: (r.salary_max as number | null) ?? null,
    salaryCurrency: (r.salary_currency as string | null) ?? null,
    salaryPeriod: (r.salary_period as string | null) ?? null,
    remoteScope: r.remote_scope as string,
    applyUrl: r.apply_url as string,
    source: (r.source as string | null) ?? "",
    atsSlug: (r.ats_slug as string | null) ?? null,
    postedAt: (r.posted_at as string | null) ?? null,
  };
}

/** Vagas de um cargo na janela (default 14d), mais recentes primeiro. */
export async function getStoreJobsByRole(
  roleQuery: string,
  opts: { days?: number; limit?: number } = {},
): Promise<StoreJob[]> {
  const supabase = getSupabaseAdmin();
  const days = opts.days ?? 14;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from("jobs")
    .select("*")
    .eq("role_query", roleQuery)
    .gte("collected_at", cutoff)
    .order("posted_at", { ascending: false, nullsFirst: false })
    .limit(opts.limit ?? 40);
  if (error) throw new Error(`jobs read: ${error.message}`);
  return (data ?? []).map(rowToStoreJob);
}

/** Última coleta do cargo (null = nunca) — controla o on-demand da aba. */
export async function latestCollectionAt(roleQuery: string): Promise<string | null> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("jobs")
    .select("collected_at")
    .eq("role_query", roleQuery)
    .order("collected_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`jobs latest: ${error.message}`);
  return (data?.collected_at as string | undefined) ?? null;
}

/** Cargos do público (ver CLAUDE.md) — eixo da coleta diária do cron.
 * Mora aqui (e não em jobs-daily) pra rota da aba poder resolver cargo
 * sem import circular; jobs-daily reexporta. */
export const DAILY_ROLE_QUERIES = [
  "Product Designer",
  "UX Designer",
  "Marketing Manager",
  "Sales Development Representative",
  "Customer Success Manager",
  "Product Manager",
  "Frontend Developer",
];

/**
 * Cargo-alvo livre → cargo canônico da coleta. Se o alvo "contém" um dos
 * cargos do cron (ou vice-versa), reusa o corpus dele ("Senior Product
 * Designer" → "Product Designer"). Senão, o próprio alvo vira role_query
 * (coleta on-demand própria, cacheada pra todos com o mesmo alvo).
 */
export function resolveRoleQuery(targetRole: string): string {
  const target = normalizeTerm(targetRole);
  for (const canonical of DAILY_ROLE_QUERIES) {
    const c = normalizeTerm(canonical);
    if (target.includes(c) || c.includes(target)) return canonical;
  }
  return targetRole.trim().slice(0, 80);
}
