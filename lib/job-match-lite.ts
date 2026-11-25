import { appearsIn, normalize } from "@/lib/skills-plan";
import type { MarketProfileKeywords } from "@/lib/types";

// Match APROXIMADO de uma vaga contra o perfil da pessoa (aba "Vagas pro
// seu alvo", decisão 05/nov). 100% determinístico, zero IA, zero custo:
// o vocabulário são as keywords do Perfil de Mercado (que nasceram das
// vagas que a própria pessoa escolheu), e a régua de matching é a MESMA
// do skills-plan (normalize + word-boundary).
//
// HONESTIDADE DO NÚMERO: isto mede "das coisas do seu alvo que ESTA vaga
// menciona, quantas o seu perfil evidencia". É um proxy barato, rotulado
// "aproximado" na UI. O match real, auditável (obrigatório=2/desejável=1,
// com evidência literal), continua sendo o do CV Tailor — que consome uso.

/** Mínimo de termos do alvo presentes na vaga pra um % fazer sentido. */
const MIN_RELEVANT_TERMS = 3;
const MAX_LISTED_TERMS = 4;

export interface JobMatchLite {
  /** 0–100. */
  percent: number;
  /** Termos do alvo presentes na vaga E evidenciados no perfil (amostra). */
  evidenced: string[];
  /** Termos do alvo presentes na vaga, SEM evidência no perfil (amostra). */
  missing: string[];
  /** Quantos termos do alvo a vaga menciona (denominador do %). */
  relevantCount: number;
}

/**
 * null = sem base pra número honesto (vaga sem descrição, perfil sem
 * documento salvo, ou menos de MIN_RELEVANT_TERMS termos do alvo na vaga).
 * A UI mostra "—" com a explicação, nunca um número inventado.
 */
export function computeJobMatchLite(
  jobDescription: string | null,
  profileText: string | null,
  keywords: MarketProfileKeywords,
): JobMatchLite | null {
  if (!jobDescription || !profileText) return null;
  const job = normalize(jobDescription);
  const profile = normalize(profileText);

  // Mesmos grupos do skills-plan: termos "matcháveis" (responsabilidades e
  // ATS são frases longas — word-boundary quase nunca acerta, distorceria).
  const vocabulary = [
    ...keywords.hardSkills,
    ...keywords.tools,
    ...keywords.softSkills,
  ];

  const seen = new Set<string>();
  const evidenced: string[] = [];
  const missing: string[] = [];
  for (const keyword of vocabulary) {
    const key = normalize(keyword.term);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (!appearsIn(job, key)) continue;
    (appearsIn(profile, key) ? evidenced : missing).push(keyword.term);
  }

  const relevantCount = evidenced.length + missing.length;
  if (relevantCount < MIN_RELEVANT_TERMS) return null;

  return {
    percent: Math.round((evidenced.length / relevantCount) * 100),
    evidenced: evidenced.slice(0, MAX_LISTED_TERMS),
    missing: missing.slice(0, MAX_LISTED_TERMS),
    relevantCount,
  };
}
