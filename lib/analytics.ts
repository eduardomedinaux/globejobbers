"use client";

import posthog from "posthog-js";
import { metaTrack } from "@/lib/meta-pixel";

// Stub de instrumentação para a métrica que importa nesta fase (ver
// CLAUDE.md "Métrica que importa nesta fase"): aha rate = % de visitantes
// que veem o score E revelam a headline reescrita.
//
// Atualizado: console.log trocado por posthog-js, mantendo os mesmos nomes
// de evento já usados no restante do código (score_viewed, headline_generated).

export type AnalyticsEvent =
  | "score_viewed"
  | "headline_generated"
  | "analysis_clicked"
  | "analysis_failed"
  | "email_submitted"
  | "analysis_started"
  // Fase 2 (SaaS): conta, dashboard, ferramentas logadas
  | "landing_viewed"
  | "signup_started"
  | "signup_completed"
  | "dashboard_viewed"
  | "tool_card_clicked"
  | "limit_reached"
  | "upgrade_waitlist_clicked"
  // Cobrança desde o início (decisão de 05/ago): usuário sem plano ativo
  // bateu no paywall e foi levado pra /assinatura
  | "plan_required"
  | "pricing_viewed"
  // Headline Optimizer logado
  | "headline_tool_viewed"
  | "headline_analysis_started"
  | "headline_score_viewed"
  // CV Tailor
  | "cv_tailor_viewed"
  | "cv_tailor_started"
  | "cv_tailor_completed"
  | "cv_tailor_failed"
  // LinkedIn Review
  | "linkedin_review_viewed"
  | "linkedin_review_started"
  | "linkedin_review_completed"
  | "linkedin_review_failed"
  | "linkedin_review_tab_changed"
  // Perfil de Mercado (ver PROPOSTA-PERFIL-DE-MERCADO.md)
  | "market_profile_started"
  | "market_profile_created"
  | "market_profile_failed"
  | "market_profile_edited"
  | "market_headline_generated"
  | "job_url_imported"
  | "job_url_import_failed"
  // Plano Pro (concessões beta/mentoria — ver lib/plan.ts e pro_grants)
  | "pro_grant_claimed"
  // Mensagens de Networking
  | "networking_viewed"
  | "networking_started"
  | "networking_completed"
  | "networking_failed"
  // Criador de Posts
  | "post_viewed"
  | "post_started"
  | "post_completed"
  | "post_failed"
  // Dashboard vivo (ativos: Perfil de Mercado + perfil salvo)
  | "profile_document_uploaded"
  | "asset_mission_clicked"
  // Market Intelligence (passo 1 da jornada)
  | "market_intel_viewed"
  | "market_intel_started"
  | "market_intel_completed"
  | "market_intel_failed"
  // Billing (Stripe)
  | "checkout_started"
  | "checkout_failed"
  | "portal_opened"
  // Onboarding Assistant (pós-aulão Turma Alpha — funil guiado de 3 passos)
  | "onboarding_viewed"
  | "onboarding_pdf_uploaded"
  | "onboarding_market_intel_clicked"
  | "onboarding_jobs_selected"
  | "onboarding_completed"
  | "onboarding_skipped"
  // Interview Prep (leva 2 — sessão de treino)
  | "linkedin_review_experience_rewritten"
  | "my_target_viewed"
  | "preview_full_cta_clicked"
  | "headline_print_pasted"
  | "market_intel_tab_changed"
  | "interview_prep_viewed"
  | "interview_prep_job_imported"
  | "interview_prep_started"
  | "interview_prep_answer_evaluated"
  | "interview_prep_completed"
  | "interview_prep_failed"
  // Preview público do CV Tailor (/preview/cv-tailor — funil da demo)
  | "preview_cv_viewed"
  | "preview_cv_job_imported"
  | "preview_cv_started"
  | "preview_cv_diagnosed"
  | "preview_cv_sample_revealed"
  | "preview_cv_failed"
  // Quiz público (/quiz — funil de topo do Instagram/anúncios)
  | "quiz_viewed"
  | "quiz_started"
  | "quiz_answered"
  | "quiz_result_viewed"
  | "quiz_email_submitted"
  | "quiz_continue_clicked"
  // Landing do workshop (/workshop)
  | "workshop_viewed"
  | "workshop_checkout_clicked"
  // Vagas pro seu alvo (estoque central — decisão 05/nov)
  | "jobs_viewed"
  | "jobs_apply_link_clicked"
  | "jobs_adapt_cv_clicked"
  | "jobs_interview_clicked";

// Eventos que viram "Lead" no Meta Pixel: e-mail deixado nos teasers
// públicos. São o sinal de conversão dos anúncios antes do cadastro.
const META_LEAD_EVENTS: ReadonlySet<AnalyticsEvent> = new Set<AnalyticsEvent>([
  "email_submitted",
  "preview_cv_sample_revealed",
  "quiz_email_submitted",
]);

export function track(event: AnalyticsEvent, props?: Record<string, unknown>) {
  posthog.capture(event, props);
  if (META_LEAD_EVENTS.has(event)) metaTrack("Lead");
}
