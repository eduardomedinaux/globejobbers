import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/supabase-server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { expandRoleQueries } from "@/lib/anthropic";
import { normalize, normalizeTitle, searchJobs, type SourcedJob } from "@/lib/job-source";
import { getStoreJobsByRole, resolveRoleQuery } from "@/lib/jobs-store";
import { cacheKeyRole } from "@/lib/market-intel";
import { getUsageStatus } from "@/lib/usage";
import type { MarketIntelRegion, MarketIntelReport } from "@/lib/types";

export const maxDuration = 60;

const REGIONS: MarketIntelRegion[] = ["us", "europe", "latam", "br"];
// Teto de requisições ao JSearch por relatório fresco. Era 24; caiu pra 12
// em 04/set: o JSearch tem rate limit por segundo, a coleta virou ondas
// com pausa (lib/job-source.ts) e 24 páginas não cabiam no maxDuration=60
// da Vercel. 12 páginas ≈ até ~120 vagas brutas — o suficiente pro MAX_JOBS.
const MAX_SOURCE_REQUESTS = 12;
// Teto de vagas que seguem pra extração (controla custo Haiku e nº de lotes).
const MAX_JOBS = 120;
// Mesmo valor usado em ../extract/route.ts — vagas por lote de extração.
const MARKET_INTEL_BATCH_SIZE = 12;

/**
 * Market Intelligence — etapa 1 (start). Fluxo completo orquestrado pelo
 * client (cabe no timeout da Vercel e no rate limit da conta Anthropic):
 *   start   → cache? devolve pronto : coleta vagas e cria staging
 *   extract → processa um lote de vagas por chamada (Haiku)
 *   finalize→ agrega em código + insight (Sonnet) + persiste + cacheia
 *
 * Cache por (cargo normalizado × região), TTL 14 dias: o segundo usuário
 * do mesmo mercado recebe o relatório pronto — custo ~zero.
 */
export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Sessão expirada. Faça login de novo." }, { status: 401 });
  }

  const usage = await getUsageStatus(user.id, "market_intel");
  if (usage.limitReached) {
    // Degustação esgotada no free → paywall (a UI leva pra /assinatura).
    if (usage.plan === "free") {
      return NextResponse.json(
        { error: "Seu uso gratuito desta ferramenta acabou.", code: "PLAN_REQUIRED", usage },
        { status: 403 },
      );
    }
    return NextResponse.json(
      { error: "Você atingiu o limite do seu plano neste mês.", code: "LIMIT_REACHED", usage },
      { status: 403 },
    );
  }

  let role: string;
  let region: MarketIntelRegion;
  try {
    const body = await request.json();
    role = String(body.role ?? "").trim().slice(0, 80);
    region = body.region;
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }
  if (role.length < 2) {
    return NextResponse.json({ error: "Informe o cargo que você quer pesquisar." }, { status: 400 });
  }
  if (!REGIONS.includes(region)) {
    return NextResponse.json({ error: "Região inválida." }, { status: 400 });
  }

  const admin = getSupabaseAdmin();
  const roleKey = cacheKeyRole(role);

  // Cache: relatório pronto e não expirado pro mesmo (cargo × região).
  const { data: cached } = await admin
    .from("market_reports")
    .select("id, report")
    .eq("role_key", roleKey)
    .eq("region", region)
    .eq("status", "ready")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (cached?.report) {
    const report = cached.report as MarketIntelReport;
    // Relatório servido conta como uso (é o valor entregue) — histórico incluso.
    const { error: insertError } = await admin.from("analyses").insert({
      user_id: user.id,
      tool_type: "market_intel",
      input_summary: role,
      input_data: { role, region, cachedReportId: cached.id },
      output_data: report,
      score: null,
    });
    if (insertError) {
      console.error("ANALYSIS_INSERT_FAILED", { userId: user.id, toolType: "market_intel", insertError });
    }
    return NextResponse.json({ cached: true, report });
  }

  // ETAPA 3 da decisão 05/nov: o relatório nasce do ESTOQUE central quando
  // ele cobre o cargo — mesma matéria-prima da aba "Vagas pro seu alvo",
  // zero JSearch quando o corpus basta, e resiliência: se a fonte cair, o
  // corpus segura o relatório. Hoje o estoque só cobre region "us" (onde a
  // coleta diária roda); nas demais regiões o fluxo segue como sempre.
  const seenKeys = new Set<string>();
  const corpusJobs: SourcedJob[] = [];
  if (region === "us") {
    try {
      const store = await getStoreJobsByRole(resolveRoleQuery(role), { days: 14, limit: 150 });
      for (const s of store) {
        // Mesma régua do searchJobs: JD curta não sustenta extração.
        if (!s.description || s.description.length < 400) continue;
        const dedupeKey = `${normalize(s.company)}|${normalizeTitle(s.title)}`;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);
        corpusJobs.push({
          dedupeKey,
          title: s.title,
          employer: s.company,
          publisher: s.source,
          description: s.description,
          isRemote: true,
          country: s.region.toUpperCase(),
        });
      }
    } catch (error) {
      // Estoque indisponível não derruba o MI — cai no fluxo de sempre.
      console.error("MARKET_INTEL_CORPUS_READ_FAILED", { role, error: String(error) });
    }
  }

  // Corpus suficiente = relatório inteiro dele (custo de coleta zero).
  const CORPUS_SUFFICIENT = 40;
  let queries: string[] = [role];
  let jobs: SourcedJob[];
  if (corpusJobs.length >= CORPUS_SUFFICIENT) {
    jobs = corpusJobs.slice(0, MAX_JOBS);
    console.log("MARKET_INTEL_CORPUS_HIT", { role, region, corpus: corpusJobs.length, fetched: 0 });
  } else {
    // Coleta fresca: expande nomenclaturas e busca em paralelo — e o que o
    // corpus tiver (mesmo pouco) entra junto, dedupado.
    try {
      queries = await expandRoleQueries(role);
    } catch (error) {
      console.error("[market-intel/start] expansion", error);
      queries = [role];
    }

    let sourced;
    try {
      sourced = await searchJobs(queries, region, MAX_SOURCE_REQUESTS);
    } catch (error) {
      console.error("[market-intel/start] search", error);
      // Fonte fora E corpus magro: só devolve erro se nem o corpus der
      // um relatório mínimo (ver checagem de 10 vagas abaixo).
      sourced = { jobs: [], requestsUsed: 0, collected: 0, failedRequests: 0, rateLimited: false };
    }

    const merged: SourcedJob[] = [...sourced.jobs];
    const mergedKeys = new Set(sourced.jobs.map((j) => j.dedupeKey));
    for (const c of corpusJobs) {
      if (mergedKeys.has(c.dedupeKey)) continue;
      merged.push(c);
    }
    jobs = merged.slice(0, MAX_JOBS);
    console.log("MARKET_INTEL_CORPUS_HIT", {
      role,
      region,
      corpus: corpusJobs.length,
      fetched: sourced.jobs.length,
    });

    if (jobs.length < 10) {
      const sourceDown =
        sourced.rateLimited ||
        (sourced.requestsUsed > 0 && sourced.failedRequests >= sourced.requestsUsed) ||
        sourced.requestsUsed === 0;
      if (sourceDown) {
        console.error("MARKET_INTEL_SOURCE_UNAVAILABLE", {
          rateLimited: sourced.rateLimited,
          failedRequests: sourced.failedRequests,
          requestsUsed: sourced.requestsUsed,
        });
        return NextResponse.json(
          {
            error:
              "Nossa coleta de vagas está com alta demanda neste momento. Tente de novo em alguns minutos — nenhum uso do seu plano foi consumido.",
          },
          { status: 503 },
        );
      }
      return NextResponse.json(
        {
          error:
            "Encontramos poucas vagas para esse cargo nessa região. Tente uma nomenclatura mais comum (em inglês) ou outra região.",
        },
        { status: 422 },
      );
    }
  }

  const { data: row, error: stagingError } = await admin
    .from("market_reports")
    .insert({
      created_by: user.id,
      role_key: roleKey,
      region,
      status: "extracting",
      raw_jobs: { role, queries, jobs },
      jobs_collected: jobs.length,
    })
    .select("id")
    .single();

  if (stagingError || !row) {
    // payloadBytes/loneSurrogates ajudam a distinguir JSON inválido
    // (caracteres tratados em lib/job-source sanitizeText) de payload
    // grande demais ou de algo que a sanitização não cobriu.
    let payloadBytes = -1;
    let loneSurrogates = -1;
    try {
      const payloadStr = JSON.stringify({ role, queries, jobs });
      payloadBytes = payloadStr.length;
      loneSurrogates =
        (payloadStr.match(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g) ?? []).length +
        (payloadStr.match(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g) ?? []).length;
    } catch {
      // JSON não serializável — o próprio -1 é diagnóstico.
    }
    console.error("MARKET_INTEL_STAGING_FAILED", {
      userId: user.id,
      stagingError,
      payloadBytes,
      loneSurrogates,
    });
    return NextResponse.json(
      { error: "Não foi possível iniciar o relatório. Tente novamente." },
      { status: 500 },
    );
  }

  return NextResponse.json({
    cached: false,
    reportId: row.id,
    totalJobs: jobs.length,
    batchSize: MARKET_INTEL_BATCH_SIZE,
    queries,
  });
}
