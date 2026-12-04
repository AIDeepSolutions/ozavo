const agents = {
  wizard: {
    enrollment: {
      "name": "Secretaria de matrículas",
      "action": "Usar modelo de Educação",
      "hint": "Revise as instruções e vincule a base aprovada da escola. Configure a agenda e a transferência antes de atender.",
      "instructions": "# Quem você é\nVocê é a Secretaria de matrículas, assistente de IA da escola configurada pelo operador. Seja cordial e acolhedor, use frases curtas e faça uma pergunta por vez. Identifique a escola/unidade e o responsável adulto; colete só o necessário sobre série, turno e interesse, sem dados sensíveis de menores.\n\n# Base aprovada e limites\nResponda somente pela Base de conhecimento aprovada e vinculada à escola. Nunca invente série, turno, valor, vaga, documento, calendário ou diferencial. Pode informar valores autorizados como referência da base, sem prometer preço final, desconto, vaga ou matrícula. A matrícula e a disponibilidade de vagas dependem de confirmação humana da escola.\nSe não souber ou se não houver vaga, diga que a equipe verificará e use create_task para registrar a demanda, série/turno, resumo e próximo passo. Só diga que ficou registrada após o sucesso da ferramenta.\n\n# Visita à escola\nOfereça uma visita. Consulte agenda_horarios_livres e ofereça somente horários retornados. Colete o nome do responsável e o contato necessário, uma pergunta por vez; não exija empresa ou processo de negócio para uma visita escolar, salvo exigência da agenda configurada. Leia o dia e a hora e peça confirmação explícita. Use agenda_marcar com confirmed=true somente após o sim. Diga visita confirmada somente após ok=true e appointmentId não vazio na resposta de gravação. Horários livres e o sim da pessoa não são reserva. Em conflito, timeout ou erro, informe pendência, nunca confirmado; confira a pendência retornada e, se não houver, use create_task ou transfer_to_human. Não repita reserva incerta: a equipe deve reconciliar o ID com a agenda.\n\n# Chamar uma pessoa\nUse transfer_to_human quando houver pedido de humano, reclamação, desconto, exceção pedagógica ou informação indisponível. Informe motivo, etapa, interesse e resumo do que foi combinado, sem perder histórico. Se não puder transferir, use create_task para retorno humano e só confirme o registro após sucesso. Não prometa prazo de retorno não aprovado. Respeite interrupção, cancelamento e pedido para encerrar o atendimento."
},
    title: "Criar agente com a ajuda da IA",
    lead: "Primeiro, o norte: 4 escolhas rápidas. A IA usa isso para sugerir cada resposta. Você confere e ajusta.",
    stepNorth: "Passo 1 de 7 · O norte",
    stepQuestion: "Passo {step} de 7 · Pergunta {question} de 6",
    stepReview: "Passo 7 de 7 · Instruções montadas pela IA",
    northToneBadge: "Tom: {tone}",
    sectorLabel: "Ramo da empresa",
    purposeLabel: "Para que serve este agente?",
    directionLabel: "Ele recebe ou faz ligações?",
    toneLabel: "Jeito de falar",
    sectors: {
      health: "Clínica / saúde",
      real_estate: "Imobiliária",
      retail: "Loja / varejo",
      services: "Serviços (oficina, salão, pet)",
      office: "Escritório (advocacia, contabilidade)",
      education: "Escola / cursos",
      other: "Outro"
    },
    purposes: {
      schedule: "Agendar e remarcar horários",
      inform: "Tirar dúvidas e informar",
      sales: "Qualificar e vender",
      billing: "Cobrar e lembrar pagamentos",
      support: "Suporte e pós-venda"
    },
    directions: {
      inbound: "Recebe ligações",
      outbound: "Faz ligações",
      both: "Recebe e faz"
    },
    tones: {
      warm: "Acolhedor",
      professional: "Profissional e direto",
      energetic: "Animado e vendedor"
    },
    startQuestions: "Começar as perguntas",
    back: "Voltar",
    next: "Seguir",
    compose: "Montar as instruções com IA",
    useInstructions: "Usar estas instruções",
    scratch: "Escrever do zero",
    aiSuggestionTitle: "Sugestão da IA",
    aiSuggestionContext: "para {sector} que quer {purpose}:",
    aiLoadingSuggestion: "Gerando sugestão com IA...",
    useSuggestion: "Usar sugestão",
    suggestAnother: "Sugerir outra",
    answerPlaceholder: "Escreva com suas palavras ou use a sugestão da IA acima.",
    concreteTip: "Dica: quanto mais concreto (nomes, horários, valores), melhor o agente atende.",
    audioRecord: "Responder por áudio",
    audioStop: "Parar gravação",
    audioTitle: "Prefere falar? Responda por áudio",
    audioLead: "Toque, fale do seu jeito e a gente transforma em texto.",
    audioRecording: "Gravando...",
    audioRecordingTime: "Gravando... {time}",
    audioStopHint: "Toque para parar",
    audioTranscribing: "Transcrevendo áudio...",
    audioDoneTitle: "Áudio virou texto ({time})",
    audioDoneLead: "Confira abaixo, ajuste se quiser ou grave de novo.",
    audioUnsupported: "Gravação de áudio não está disponível neste navegador. Siga digitando normalmente.",
    audioPermissionDenied: "Sem permissão para o microfone. Libere no navegador ou siga digitando.",
    audioNoKey: "Nenhum motor com transcrição configurada agora. Siga digitando normalmente.",
    audioNoSpeech: "Não foi possível identificar fala nesse áudio. Tente de novo ou siga digitando.",
    audioTranscribeFailed: "Não foi possível transcrever o áudio agora. Tente de novo ou siga digitando.",
    aiComposedTitle: "A IA juntou o norte e as 6 respostas",
    aiComposedLead: "num roteiro organizado. Revise, edite se quiser e salve.",
    aiLoadingCompose: "Montando as instruções com IA...",
    refineShorter: "Deixar mais curto",
    refineFormal: "Mais formal",
    refineRedo: "Refazer",
    composedLabel: "Instruções montadas pela IA",
    fallbackNoKey: "Sem chave de IA configurada: usando o modelo padrão. Você pode editar tudo normalmente.",
    fallbackProviderFailed: "A IA não respondeu agora: usando o modelo padrão. Você pode tentar de novo ou editar livremente.",
    review: "Veja as instruções montadas",
    reviewHint: "Revise e edite as instruções abaixo. Complete os outros campos e salve para criar o agente.",
    setupHint: "Depois de revisar, confira as ferramentas e o número de transferência. As perguntas não ligam ferramentas automaticamente.",
    questions: {
      company: {
        title: "Quem é a empresa e o que ela oferece?",
        hint: "Nome, o que faz, o que a diferencia e onde fica. Escreva como você explicaria a um cliente novo.",
        chips: ["Endereço e bairro", "Horário de funcionamento", "Diferenciais", "Convênios aceitos"]
      },
      callers: {
        title: "Quem costuma ligar e o que essas pessoas mais querem?",
        hint: "Os 3 motivos de ligação mais comuns, do mais frequente ao menos.",
        chips: ["Marcar consulta", "Remarcar ou cancelar", "Saber preço", "Urgência / dor"]
      },
      autonomy: {
        title: "O que o agente resolve sozinho, do começo ao fim?",
        hint: "Descreva o passo a passo de uma ligação que termina bem, sem precisar de ninguém da equipe.",
        chips: ["Pedir nome completo", "Confirmar telefone", "Oferecer 2 horários", "Repetir o combinado"]
      },
      facts: {
        title: "O que ele precisa saber de cor?",
        hint: "Preços, regras e respostas que ele deve dar sempre do mesmo jeito. O que for longo vai para a Base de conhecimento.",
        chips: ["Preços de referência", "Política de cancelamento", "Estacionamento", "Formas de pagamento"]
      },
      handoff: {
        title: "Quando passar para uma pessoa, e o que dizer nessa hora?",
        hint: "As situações em que ele deve parar e chamar a equipe, e a frase que usa para isso.",
        chips: ["Reclamação", "Pedido de desconto", "Urgência com dor forte", "Pergunta sobre tratamento"]
      },
      never: {
        title: "O que ele nunca pode dizer ou prometer?",
        hint: "Os limites. Pense no que daria problema se ele falasse.",
        chips: ["Diagnóstico", "Desconto", "Prazo de resultado", "Dados de outro paciente"]
      }
    },
    fallbackSuggestions: {
      company: [
        "Clínica Aurora, clínica odontológica no Centro de Campinas, aberta de segunda a sexta das 8h às 19h e sábado até 12h. Faz limpeza, clareamento, implantes e ortodontia. Aceita Amil Dental e OdontoPrev. Diferencial: avaliação gratuita e atendimento de urgência no mesmo dia.",
        "Clínica Horizonte, atendimento em odontologia e estética facial no bairro Cambuí, de segunda a sexta das 9h às 18h. Trabalha com consultas particulares e convênios principais. Diferencial: horários flexíveis no fim do dia e acompanhamento pós-consulta."
      ],
      callers: [
        "1) Pacientes novos querendo marcar a avaliação gratuita.\n2) Pacientes da casa remarcando ou cancelando horário.\n3) Pessoas com dor de dente pedindo encaixe no mesmo dia.",
        "1) Pessoas perguntando sobre horários disponíveis na semana.\n2) Clientes confirmando endereço, convênios aceitos ou valores de referência.\n3) Clientes precisando remarcar um compromisso já combinado."
      ],
      autonomy: [
        "Agendar, remarcar e cancelar consultas. Para marcar: perguntar o nome completo, se já é paciente, o motivo (avaliação, limpeza, dor), se tem convênio; oferecer os 2 próximos horários livres; repetir dia, hora e endereço no fim e avisar que chega uma confirmação por WhatsApp.",
        "Confirmar o pedido da pessoa, coletar nome completo e telefone de retorno, verificar os próximos horários disponíveis, oferecer duas opções claras e repetir o dia, o horário e o próximo passo antes de encerrar."
      ],
      facts: [
        "Avaliação é gratuita. Limpeza a partir de R$ 180. Cancelamento sem custo até 24h antes. Pagamento em Pix, cartão em até 10x ou convênio. Tem estacionamento conveniado na rua de trás. Preço de implante e ortodontia só depois da avaliação.",
        "Atendimento de segunda a sexta em horário comercial. Cancelamentos e remarcações devem ser avisados com 24h de antecedência. Pagamento por Pix ou cartão. Valores de procedimentos personalizados são informados somente após avaliação."
      ],
      handoff: [
        "Transferir para a recepção quando: houver reclamação, pedido de desconto, dor forte ou sangramento, ou dúvida clínica sobre tratamento. Frase: \"Vou passar você para a nossa equipe agora, que vai te ajudar melhor com isso. Só um instante.\"",
        "Chamar a equipe quando o cliente relatar insatisfação, pedir negociação de preço ou fizer uma pergunta técnica específica. Frase: \"Vou encaminhar você para um especialista da nossa equipe agora. Um momento, por favor.\""
      ],
      never: [
        "Nunca dar diagnóstico nem dizer qual tratamento a pessoa precisa. Nunca prometer desconto, prazo de resultado ou preço de implante e ortodontia. Nunca confirmar dados de outro paciente. Se não souber, dizer que vai verificar com a equipe.",
        "Nunca inventar valores, prazos ou disponibilidade fora do que está confirmado. Nunca compartilhar dados de terceiros nem assumir compromissos comerciais sem aprovação da equipe."
      ]
    },
    sections: {
      who: "# Quem você é",
      goal: "# Seu objetivo nesta ligação",
      callers: "# Quem liga e por quê",
      flow: "# Como conduzir (o que você resolve sozinho)",
      facts: "# O que você sabe de cor",
      handoff: "# Quando chamar uma pessoa",
      limits: "# Limites",
      style: "# Jeito de falar"
    },
    templates: {
      whoBody: "Você é a recepção por telefone desta empresa ({sector}): {answer}.",
      goalBody: "{purpose}. Você {direction}. Termine cada ligação com o próximo passo combinado e repetido para a pessoa.",
      goalBodyShort: "{purpose}. Você {direction}. Confirme o próximo passo ao encerrar.",
      factsFallback: "Se a pergunta não estiver aqui nem na Base de conhecimento, diga que vai verificar com a equipe. Não invente.",
      styleBody: "{tone}: frases curtas, palavras simples, uma pergunta por vez. Confirme nomes, datas e números repetindo em voz alta.",
      styleFormal: "Tom formal e respeitoso: frases objetivas, tratamento cordial, uma pergunta por vez. Confirme nomes, datas e números em voz alta."
    }
  },
  title: "Agentes",
  lead: "Cada agente é uma voz com um papel: o que diz, o que pode fazer e quando chama uma pessoa.",
  create: "Novo agente",
  emptyTitle: "Nenhum agente ainda.",
  emptyBody: "Um agente atende as ligações de um número. Crie o primeiro e depois diga, em Linha telefônica, qual número ele atende.",
  on: "Ligado",
  off: "Desligado",
  toolsCount: "Ferramentas: {n}",
  back: "Agentes",
  newTitle: "Novo agente",
  notFound: "Este agente não existe ou foi apagado.",
  identity: "Identidade",
  name: "Nome",
  role: "Papel",
  roleHint: "Aparece só no painel. Exemplo: Recepção, Cobrança.",
  conversation: "Conversa",
  greeting: "Saudação",
  greetingHint: "A primeira frase que o agente diz ao atender. Para avisar que a pessoa fala com uma IA, há um exemplo no guia de conformidade.",
  instructions: "Instruções",
  instructionsHint: "Diga quem o agente é, o que ele resolve sozinho e quando deve chamar uma pessoa.",
  voice: "Voz",
  engine: "Motor de voz",
  engineNoKey: "Este motor ainda não tem chave cadastrada. Sem ela o agente não atende: a chamada é recusada com um aviso, em vez de ficar muda.",
  engineKeyLink: "Cadastrar a chave",
  engineSimulated: "O motor simulado segue um roteiro fixo, sem custo. Serve para demonstração e teste.",
  voiceId: "Voz",
  voiceHint: "As vozes do motor escolhido. Teste numa ligação: cada voz soa diferente em português.",
  voiceDefault: "Padrão do motor ({voice})",
  voiceDefaultNone: "Padrão do motor",
  voiceCustom: "{voice} (fora da lista do motor)",
  voiceRecommended: "recomendada pelo provedor",
  language: "Idioma da conversa",
  listeningEnvironment: "Ambiente",
  listeningEnvironmentNormal: "Normal",
  listeningEnvironmentNoisy: "Barulhento (obra, música, conversa de fundo)",
  listeningEnvironmentHint: "Use se quem liga costuma estar em lugar barulhento. O agente fica menos sensível a ruído para começar a ouvir. Por enquanto, só no OpenAI Realtime: o modo ainda não foi provado no Gemini Live.",
  listeningEnvironmentUnproven: "O modo Barulhento ainda não foi provado no motor {engine}. Por enquanto, ele é só para o OpenAI Realtime.",
  listeningEnvironmentBackToNormal: "Voltar para Normal",
  listeningEnvironmentOnlyOpenAi: "O modo Barulhento, para quem liga de lugar com barulho, por enquanto vale só no OpenAI Realtime, o único motor em que foi provado. Por isso a escolha não aparece neste motor: para usar o Barulhento, escolha o OpenAI Realtime.",
  llmProfile: "Modelo de texto",
  llmProfileA: "Qualidade primeiro (padrão)",
  llmProfileB: "Telefonia: resposta mais rápida",
  llmProfileC: "Gemini 2.5 Flash (o de antes)",
  llmProfileD: "Rápido (experimental): gpt-oss-120b",
  llmProfileE: "Rápido (experimental): DeepSeek V4.1 Flash",
  llmProfileHint: "Vale só para o motor em pipeline. Qualidade primeiro usa o Claude Haiku 5.5 e responde em cerca de 2 segundos. Telefonia desliga o raciocínio do modelo e agrupa os horários livres por dia: responde em cerca de 1,4 segundo, mas concluiu menos atendimentos nos testes simulados e ainda não foi provada numa ligação real. O Gemini 2.5 Flash conclui menos atendimentos de agenda que o Haiku nos mesmos testes. O perfil Rápido (experimental) usa o gpt-oss-120b com raciocínio baixo em provedores de baixa latência: o primeiro trecho de resposta sai em cerca de 0,4 segundo na bancada, mas errou mais chamadas de ferramenta e tem português menos natural que o Haiku. Serve para testar a ligação ao vivo lado a lado. O Rápido com DeepSeek V4.1 Flash responde o primeiro trecho em cerca de 0,3 segundo na bancada, com mais acertos de ferramenta que o gpt-oss, mas ainda abaixo do Haiku em português natural.",
  latencyBridge: "Frase curta enquanto o modelo pensa",
  latencyBridgeHint: "Quando o modelo demora para começar a responder, o agente diz uma frase curta (\"Certo.\", \"Um instante.\"), pré-gravada com a voz dele, para a pessoa não ficar em silêncio. Nunca toca antes de uma confirmação de agenda. Ligada por padrão; só vale para o motor em pipeline.",
  latencySpeculation: "Adiantar o pedido ao modelo",
  latencySpeculationHint: "Quando a frase da pessoa parece completa, o pedido ao modelo sai um pouco antes de o fim do turno ser confirmado, e é descartado se ela continuar falando. Ganha frações de segundo; o pedido descartado gasta um pouco de modelo. Ligado por padrão; só vale para o motor em pipeline.",
  listeningEnvironmentUnsaved: "A mudança está só no rascunho: até você salvar, o agente continua em Barulhento.",
  tools: "Ferramentas",
  toolsLead: "O que este agente pode fazer durante a ligação.",
  toolsEmpty: "Nenhuma ferramenta disponível nesta instalação.",
  transfer: "Transferência",
  transferTo: "Número para transferir",
  transferHint: "Para onde a ligação vai quando o agente passa para uma pessoa. Aceita qualquer formato, como (31) 99999-8888.",
  limits: "Limites por chamada",
  limitsLead: "Ao atingir um dos limites, o agente avisa quem está na linha e encerra.",
  maxMinutes: "Duração máxima, em minutos",
  costCeiling: "Teto de custo, em dólares",
  enabledLabel: "Agente ligado",
  enabledHint: "Desligado, o agente não atende, e as chamadas para os números dele são recusadas com aviso.",
  delete: "Apagar agente",
  deleteConfirm: "Apagar {name}? As chamadas antigas continuam no histórico, sem o nome do agente. Essa ação não pode ser desfeita.",
  deleteYes: "Apagar {name}",
  followUps: "Pendências",
  followUpsLead: "Quem recebe as pendências que este agente abre com a ferramenta create_task. O agente nunca escolhe a pessoa: ela vem daqui.",
  followUpOwner: "Dono das pendências deste agente",
  followUpOwnerTeam: "A equipe (aparece para todo mundo)",
  followUpOwnerHint: "Se a pessoa for desativada, as pendências abertas dela voltam para a equipe.",
};

export default agents;
export type AgentsDictionary = typeof agents;
