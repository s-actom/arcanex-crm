---
impacto: exige_acao
secao: alterado
titulo: Tokens de API seguem o acesso de quem os criou, e configurar a IA pede permissão própria
---

O token de API vale enquanto a pessoa que o criou fizer parte da empresa, e com o papel que ela tem. Ler ou alterar a configuração do agente de IA por token pede papel de administrador e as permissões de configuração. Um token não lê nem altera contato marcado como pessoal.

## Requer atenção

Só precisa agir quem tem uma integração ou um aplicativo ligado ao CRM por token. Quem usa o CRM só pelas telas não precisa fazer nada.

1. Se a integração responder 401 depois de atualizar, quem criou o token já não faz parte da empresa. Crie outro com uma pessoa ativa e troque-o na integração.
2. Se ela responder `Token missing required scope` ao configurar o agente de IA, crie um token com `mcp:read`, `mcp:write`, `role:admin`, `config:read` e `config:write`, e revogue o antigo.
3. Um módulo conectado com a área de agentes deixa de listar as versões de um assistente pela API. Não há token que mude isso.
