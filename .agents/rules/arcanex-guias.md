---
trigger: always_on
description: Guias do assistente do Arcanex CRM — quando usar cada um
---

Este repositório embute guias (skills em `.agents/skills/`) para situações recorrentes. Quando o pedido
casar, carregue o guia antes de agir — a pessoa pode não saber que ele existe:

- instalar, subir, atualizar, consertar a instalação numa VPS, domínio, Supabase, WhatsApp
  que não conecta → `arcanex-instalar`
- usar o CRM no dia a dia, encontrar uma tela, entender um fluxo ou configurar algo pela interface → `arcanex-operacao`
- configurar o CRM para um cliente ou nicho (clínica, imobiliária, serviços, curso, loja,
  escritório de advocacia): agentes, roteadores, follow-ups, base de conhecimento → `arcanex-cliente-novo`
- revender o CRM como SaaS: painel do dono, planos, teste grátis, cobrar os clientes pela Stripe ou pelo
  Asaas, régua de atraso, nota fiscal, contrato com o cliente final → `arcanex-saas`
- desempenho, conversão, custo de IA, funil, relatório, "o agente está vendendo?" → `arcanex-metricas`
- o agente responde errado, passa tudo para humano, não usa a agenda, melhorar o prompt → `arcanex-prompt`
- contribuir, corrigir um bug, abrir ou atualizar um PR, migration, conflito com a main → `arcanex-contribuir`
  (rode `bash .agents/skills/arcanex-contribuir/scripts/quem-sou.sh` primeiro: se disser
  `mantenedor`, este guia fica quieto)
- criar extensão, plugin, módulo ou tema de nicho; "isto é núcleo ou extensão?" → `arcanex-extensao`
- atualizar aulas, traduções e capturas do curso visual após mudanças do CRM → `arcanex-curso`

Escrevendo código aqui: `arcanex-doutrina` (as regras que mais custam) e `sistema-vivo` (o gate
de arquitetura). A doutrina completa é o `CLAUDE.md` da raiz; o contrato portável é o `AGENTS.md`.
