// Assuntos que uma pergunta de pesquisa não pode tocar (RF-07, PDF): situação socioeconômica e
// criança. A pesquisa é com o responsável, sobre o serviço da escola; perfilar criança ou inferir
// renda e benefício fica fora do MVP. Arquivo separado para a cerca `retention-send-nothing` poder
// proibir esses termos no resto do módulo (campos, colunas, rotas) sem proibir esta lista.
export const FORBIDDEN_TOPIC = /\b(renda|salário|salario|bolsa|benefício|beneficio|socioecon\w*|income|salary|wage|poverty|pobreza|filh[oa]s?|criança|crianca|aluno|aluna|child\w*|kid\w*)\b/i;
