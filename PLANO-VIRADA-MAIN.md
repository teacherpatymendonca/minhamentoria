# Plano da virada: levar a app-2027 para o main (site real dos alunos)

Escrito em 08/12/2026. **Nada deste plano foi executado.** O `main` e o banco real continuam como estavam.
Regra de ouro: só executo qualquer passo no `main` depois do seu **"sim"** explícito, no dia combinado.

Legenda: **[VOCÊ]** = só você pode fazer. **[EU]** = eu faço (e conto o que fiz). **[JUNTAS]** = eu preparo, você confirma.

---

## 0. Resumo em 8 linhas
1. Dias antes: backup do banco real (2 vezes: uma agora, outra no dia).
2. Dias antes: colar as 3 variáveis novas em **Production** (o site atual ignora elas: sem risco).
3. No dia (horário sem aulas): backup final, "sim" seu, eu faço a virada (1 comando), a Vercel publica em ~2 minutos.
4. Eu confiro o site; você faz o teste com 1 aluno real (só olhar) e com um aluno de teste seu (e-mail).
5. Se algo estranho: voltar atrás em 2 minutos pela Vercel (item 4 abaixo).
6. Os alunos continuam entrando pelo **link antigo**. **Não ligue "Exigir login" no primeiro dia.**
7. Só depois, aos poucos: cadastrar e-mails, vincular alunos ao Notion, avisar os alunos.
8. Dados de teste no Notion e no banco de teste: limpar depois (lista no fim).

---

## 1. Backup do banco real (Turso) e como restaurar

### Por que
O app novo **só acrescenta** colunas e tabelas ao banco (não apaga nada). Mesmo assim, antes de qualquer mudança guardamos uma cópia, de preferência **duas**.

### O que eu já deixei pronto (testado só com dados fictícios)
- `scripts\backup-banco.js`: lê o banco e salva tudo num arquivo `backups\backup-AAAA-MM-DD-HHMMSS.json`. **Só lê, nunca altera.** Confere sozinho que o número de linhas bate.
- `scripts\restaurar-banco.js`: restaura um backup. **Por padrão só simula.** Só altera se você usar `--executar`. Recusa banco de destino que já tenha dados e recusa o banco que o app usa.
- `.env.producao`: arquivo **em branco** na pasta do projeto, para você preencher. O git ignora (não vai para o GitHub).
- A pasta `backups\` também é ignorada pelo git.

### Jeito mais simples (recomendado, testado em 08/12/2026): baixar o arquivo do Turso
Sem token e sem `.env.producao`:
1. **[VOCÊ]** No **seu navegador normal**, abra `https://app.turso.tech/teacherpatymendonca/databases/paty-mendonca`, role até **Export Database** e clique em **Download SQLite File**. O arquivo `paty-mendonca.db` cai em Downloads.
2. **[VOCÊ ou EU]** Copie o arquivo para `backups\` e rode (PowerShell, na pasta do projeto):
   ```
   Copy-Item $HOME\Downloads\paty-mendonca.db backups\paty-mendonca-AAAA-MM-DD.db
   $env:TURSO_URL = "file:backups/paty-mendonca-AAAA-MM-DD.db"
   node scripts/backup-banco.js
   ```
   Deve aparecer **"Backup conferido e salvo"**, com as linhas de cada tabela. Em 08/12/2026 o banco real tinha **alunos 21, sessoes 65, respostas 726**.
3. Para restaurar, use o `.json` gerado (seção "Como restaurar" abaixo). O arquivo `.db` baixado também serve de cópia extra.
4. O painel do navegador do app **não** consegue copiar/baixar para o Windows: faça o download no navegador normal.
5. **Não use "Invalidate All Tokens"** no Turso: ele derruba também o token que o site real usa.

### Passo a passo do backup por token (alternativa)
1. **[VOCÊ]** No site do Turso (`turso.tech`, entrar → seu banco real), pegue:
   - o **endereço do banco** (começa com `libsql://`);
   - um **token novo** só para o backup (menu do banco → *Generate token*; se existir a opção **Read-only** / somente leitura, marque).
2. **[VOCÊ]** Abra `C:\Users\user\Documents\minhamentoria\.env.producao` no Bloco de Notas e preencha só as 2 primeiras linhas (sem aspas, sem espaço):
   ```
   TURSO_URL=libsql://...
   TURSO_TOKEN=...
   ```
   Salve. **Não cole esses valores no chat.**
3. **[VOCÊ]** Abra o terminal na pasta do projeto e rode:
   ```
   node scripts/backup-banco.js
   ```
   Deve aparecer **"Backup conferido e salvo: ...\backups\backup-....json"**. Se aparecer `[AVISO] ... banco de TESTE`, o endereço está errado: confira.
4. **[VOCÊ]** Guarde uma **cópia do arquivo** num lugar privado (pen drive ou pasta só sua). Ele tem **nomes e e-mails de alunos e responsáveis**: nunca no GitHub, nunca em pasta compartilhada.
5. Repita o backup **no dia da virada** (passo B1) e depois **apague o token de backup** no Turso.

### Como restaurar (só se os dados forem danificados, o que é muito improvável)
O jeito mais seguro é restaurar num **banco novo e vazio**, sem tocar no atual:
1. **[VOCÊ]** No Turso, crie um banco novo (ex.: `fluent-self-restaurado`) e um token para ele.
2. **[VOCÊ]** No `.env.producao`, preencha `TURSO_DESTINO_URL` e `TURSO_DESTINO_TOKEN` com os dados do banco novo.
3. **[VOCÊ]** Simule primeiro (não altera nada):
   ```
   node scripts/restaurar-banco.js --arquivo backups/NOME-DO-BACKUP.json
   ```
   Deve mostrar `Destino: vazio`.
4. **[VOCÊ]** Restaure de verdade:
   ```
   node scripts/restaurar-banco.js --arquivo backups/NOME-DO-BACKUP.json --executar
   ```
   Deve terminar com **"Restauração conferida: todas as tabelas têm a mesma quantidade de linhas do backup"**.
5. **[JUNTAS]** Na Vercel, em Production, troque `TURSO_URL` e `TURSO_TOKEN` para os do banco novo e faça **Redeploy** de Production. Eu confiro a lista.
6. O Turso também pode oferecer restauração por ponto no tempo, dependendo do plano. Confira no painel dele; nosso backup não depende disso.

---

## 2. O que muda para os alunos reais e o que continua igual

### Continua igual
- **O link antigo do aluno** (`/aluno?codigo=...`) continua funcionando. Ele só para se **você** ligar "Exigir login" para aquele aluno.
- Os **exercícios, as respostas salvas e o progresso** de todos os alunos.
- A **senha do painel** e as funções de sempre (criar aluno, criar/editar/duplicar/deletar sessão, ver respostas, renomear).
- A **sessão mais recente** que você cria continua sendo a que abre por padrão.
- O **banco real**: nenhuma linha é apagada ou trocada na virada.

### Muda
- **Menu inferior** em todas as telas do aluno: Home, Exercises, Journey, Goals (no visual divertido: My path, Let's play!, My stars).
- **Telas novas:** Home, Journey, Goals e o relatório do semestre. **Enquanto o aluno não estiver vinculado ao Notion, elas ficam "em breve".** Em dezembro, mesmo vinculado, elas aparecem vazias, porque as tabelas de 2027 ainda não têm aulas reais.
- **Login por link no e-mail** (`/entrar`), com sessão de 90 dias. Só funciona para quem tiver e-mail cadastrado no painel.
- **"Practice what we saw":** exercícios extras sugeridos pelo Banco de Códigos, a partir da última aula. Só aparece com o aluno vinculado e com material etiquetado.
- **Visual divertido automático** para aluno "Criança" no Notion (quando o aluno ainda não escolheu o visual sozinho). Cuidado ao vincular uma criança: o visual dela pode mudar.
- **Painel (só você vê):** e-mail e acesso por aluno, caixa Notion (vincular, conferir, atualizar, desligar a prática), avisos de pacote incompleto, selo "prática" nas sessões abertas pelo aluno.
- **Banco:** na primeira abertura o app acrescenta colunas e tabelas (e-mail, sessões de login, cópia do Notion, etc.). Só acrescenta. O código antigo continua funcionando com elas.
- **Pacotes de código:** nova dependência `pdfkit` (relatório em PDF), instalada pela Vercel sozinha.
- **Variáveis de Production:** `NOTION_TOKEN`, `APP_URL`, `RESEND_API_KEY` (item 3).
- Entram também no `main` as 2 correções que ele tem a mais (botão "Deletar" visível). A simulação do merge **não tem conflitos**.

### Fica desligado até você ligar
- "Exigir login por e-mail" (o link antigo continua valendo).
- E-mails para alunos: só saem quando você clicar "Enviar link de acesso" ou o aluno pedir em `/entrar`.

---

## 3. Variáveis de Production (você cola os valores)

**Quando:** podem ser criadas **dias antes** da virada. O site atual não usa essas variáveis, então não há risco. Elas passam a valer quando o código novo for publicado.

**Cuidado fixo (lição do incidente):** em cada formulário, o campo **Environments** deve mostrar **só "Production"**. Eu preparo cada formulário; você confere e cola.

| Variável | Valor | Tipo | Onde conseguir |
|---|---|---|---|
| `NOTION_TOKEN` | o token da integração "Fluent Self App" (começa com `ntn_`) | Secret | Notion → Ferramentas do desenvolvedor → Conexões → Fluent Self App → ícone de copiar |
| `APP_URL` | `https://minhamentoria.vercel.app` (sem barra no fim). Confirme em Vercel → Domains qual é o endereço de produção | Config | você confirma, eu digito |
| `RESEND_API_KEY` | **chave nova só para Production** | Secret | Resend → API Keys → Create → nome `Fluent Self (Production)`, *Sending access*, domínio `teacherpatymendonca.com.br` |

Observações:
- `EMAIL_REMETENTE` **não precisa**: o padrão já é `The Fluent Self <acesso@teacherpatymendonca.com.br>`.
- Uma chave do Resend só para Production permite revogar uma sem afetar a outra (a da preview continua separada).
- **A cola já deu errado antes** (colou o nome da variável, depois a palavra "Secret"). Antes de salvar: o valor do Notion começa com `ntn_` e o do Resend com `re_`.

Passo a passo de cada variável:
1. **[JUNTAS]** Eu abro Vercel → Settings → Environment Variables → Add Environment Variable, escrevo a **Key**, deixo o ambiente só **Production** e o campo Value vazio.
2. **[VOCÊ]** Copia o valor (Notion ou Resend), clica em **Value**, **Ctrl+V**, confere o começo (`ntn_` / `re_`), clica **Save**.
3. **[EU]** Depois de cada Save, leio a lista de variáveis e confiro: Production com `TURSO_URL`, `TURSO_TOKEN`, `SENHA_PAINEL` + as novas; Preview (app-2027) intacta.
4. Não é preciso Redeploy agora: o deploy da virada já leva as variáveis.

---

## 4. Como voltar atrás em poucos minutos

**Antes da virada, o deploy de produção atual é o commit `8dff29e`** (main, "Refaz o deploy de producao com as variaveis de ambiente corrigidas"). Ele fica guardado na Vercel.

### Opção A: pela Vercel (mais rápida, ~2 minutos, sem código)
1. **[VOCÊ]** Vercel → projeto theapp → **Deployments** → filtro **Production**.
2. Abra o deploy do commit **`8dff29e`**.
3. Menu **"..."** → **Promote to Production** (o *Instant Rollback* aparece apagado no plano Hobby; o *Promote* funciona).
4. Se pedir "Verify Your Identity", digite o código que chega no e-mail.
5. Resultado: o site volta **exatamente** ao código antigo. O banco fica com as colunas/tabelas novas, que são inofensivas.

### Opção B: desfazer no GitHub (definitivo)
- **[EU]**, depois do seu **"commitar"**: desfaço o merge (`git revert` do commit de merge) e envio para o `main`. A Vercel publica em ~2 minutos.
- Use depois da Opção A: a A é temporária (o próximo envio ao `main` publicaria o código novo de novo).

### Opção C: só desligar uma parte
- E-mail com problema: apague `RESEND_API_KEY` de Production e faça Redeploy. O login por link para; **os links antigos continuam**.
- Notion com problema: apague `NOTION_TOKEN` de Production e faça Redeploy. Home/Journey/Goals voltam para "em breve".

### Quando voltar atrás
- O painel não abre ou dá erro.
- Um aluno não consegue abrir o link antigo ou os exercícios não aparecem.
- As respostas não salvam.
- Qualquer erro 500 / tela em branco.

### O que protege
- Se o **build** falhar, a Vercel **mantém o site antigo no ar** (não publica o novo).
- O link antigo continua valendo durante todo o processo.
- Não há mudança destrutiva no banco; **o banco não precisa de restauração** para voltar atrás.

---

## 5. Teste logo depois da virada

### Princípios
- **Não mexer em dados de aluno real** além de olhar. Nada de digitar respostas, finalizar sessão ou trocar e-mail de aluno real.
- **Nenhum e-mail para aluno ou responsável real.** O teste de e-mail usa um aluno de teste **seu**.

### Passo a passo (no dia, logo depois que a Vercel mostrar "Ready")
1. **[EU]** Confiro sem senha: `/painel` abre, `/entrar` abre (200), e a Vercel mostra o deploy de Production "Ready" com o commit novo.
2. **[VOCÊ]** **Escolha 1 aluno real e me avise o NOME antes** (não mande o código/link dele no chat). Prefira um **adulto**. Evite criança no primeiro teste (o visual divertido automático só entra depois de vincular ao Notion).
3. **[VOCÊ]** Abra o link antigo desse aluno e **só olhe**:
   - a página carrega como sempre, os exercícios aparecem;
   - aparece o **menu inferior** novo;
   - toque em Home, Journey e Goals: devem abrir **sem erro** (em branco/"em breve" é normal).
   - **Não** responda nada, **não** finalize.
4. **[VOCÊ]** No painel real, crie um aluno **"TESTE — Paty"** com o **seu e-mail** (Cadastrar e-mail → "Do(a) próprio(a) aluno(a)").
5. **[VOCÊ]** Clique em **Enviar link de acesso**. Confira que aparece *"Link enviado"*, que o e-mail chega de `acesso@teacherpatymendonca.com.br`, e que o botão abre a Home do aluno de teste (no site real **não** há tela de login da Vercel).
6. **[VOCÊ]** Apague o aluno **"TESTE — Paty"**: use **"Deletar aluno"** (o botão do fim do card) **somente nesse aluno de teste**. Confira o nome na janela de confirmação antes de aceitar.
7. **[EU]** Confiro que a lista de variáveis de Production continua certa e que o painel mostra a linha **"✉️ Envio de e-mail ligado"**.
8. Se tudo certo: **pronto**. Se algo falhar, Opção A do item 4.

### Depois da virada, nos dias seguintes (sem pressa)
- Cadastrar o e-mail de cada aluno (ou do responsável, se menor) no painel.
- Vincular cada aluno ao Notion quando houver aulas de 2027 registradas.
- Avisar os alunos de que vão receber um link por e-mail. **Não** ligar "Exigir login" até os e-mails estarem conferidos.

---

## 6. Ordem do dia da virada (resumo)
1. Escolher um horário **sem aulas** (por exemplo, domingo de manhã).
2. **[VOCÊ]** Backup do banco real (passo 1.3). Confirmar a mensagem "conferido e salvo".
3. **[EU]** Conferir as variáveis de Production (3 novas + as antigas).
4. **[VOCÊ]** Dizer: **"sim, pode fazer a virada"**.
5. **[EU]** Merge da `app-2027` no `main` e envio. A Vercel publica.
6. **[EU]** Conferir o deploy "Ready" e as páginas.
7. **[VOCÊ]** Teste do item 5.
8. **[VOCÊ]** Apagar o token de backup no Turso.

---

## 7. Limpeza depois dos testes (sem pressa; só com o seu "pode apagar")
Notion:
- Pacote **"TESTE — apagar"** (Pacotes 2027)
- Aluno **"TESTE — Aluno Fictício"** (Alunos)
- Os **3 marcos de teste** (Metas 2027)

Painel da preview:
- **Desvincular** a Ana Teste (botão dentro da caixa Notion; **não** use "Deletar aluno").

Real, depois da virada:
- Aluno **"TESTE — Paty"** (apagado no passo 5.6).
- Token de backup no Turso.
