import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/supabase-server";
import { getSupabaseAdmin } from "@/lib/supabase";

// Uma vaga do estoque, com descrição — alimenta o pré-preenchimento do
// CV Tailor e do Interview Prep (?job=<jobId>). Os caminhos por link/texto
// colado continuam existindo; isto é só a segunda porta (decisão 05/nov).

export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  { params }: { params: { jobId: string } },
) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Sessão expirada. Faça login de novo." }, { status: 401 });
  }

  const jobId = decodeURIComponent(params.jobId ?? "").trim();
  if (!jobId || jobId.length > 200) {
    return NextResponse.json({ error: "Vaga inválida." }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("jobs")
    .select("job_id, title, company, description, apply_url")
    .eq("job_id", jobId)
    .maybeSingle();
  if (error) {
    console.error("JOBS_ONE_READ_FAILED", { jobId, error: error.message });
    return NextResponse.json({ error: "Não foi possível carregar a vaga." }, { status: 502 });
  }
  if (!data || !data.description) {
    // Expurgada ou sem descrição — a UI cai no caminho de colar link/texto.
    return NextResponse.json({ error: "Vaga não encontrada." }, { status: 404 });
  }

  return NextResponse.json({
    job: {
      jobId: data.job_id,
      title: data.title,
      company: data.company,
      description: data.description,
      applyUrl: data.apply_url,
    },
  });
}
