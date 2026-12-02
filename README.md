# AgroSol Engenharia — proposta de nova versão do site

Proposta de redesenho e revisão técnica do site da AgroSol Engenharia (energia solar para o agronegócio, SP e Sul de Minas), feita a partir do repositório original [gmcardoso09/agrosol](https://github.com/gmcardoso09/agrosol), commit `c60803b`.

- **Demonstração:** https://noquela.github.io/agrosol/
- **Original no ar:** https://gmcardoso09.github.io/agrosol/Solar/

O conteúdo, os textos comerciais, o motor de cálculo e a marca são do autor original. Este repositório existe para mostrar a proposta a ele; se for adotada, basta copiar a pasta `Solar/` e o `404.html` por cima do repositório original.

## Como rodar

O site é estático (HTML, CSS e módulos JavaScript, sem etapa de build). Qualquer servidor de arquivos serve:

```bash
cd Solar
python -m http.server 8080
# abra http://localhost:8080
```

Abrir o `index.html` direto pelo sistema de arquivos não funciona, porque módulos JavaScript exigem `http://`.

## O que mudou

### Visual e estrutura

- Página inicial única com seções numeradas (diagnóstico, escopo técnico, comparativo, como funciona, ferramentas, normas, atendimento, dúvidas). As antigas abas "Engenharia" e "Normas ABNT" viraram seções; os endereços `#/engenharia` e `#/normas` continuam funcionando.
- Estimativa de economia no topo da página, calculada pelo mesmo motor do simulador (controle da conta de luz e três cenários).
- Ilustração interativa do fluxo de energia também na página inicial, acompanhando a estimativa.
- Diagrama de atendimento desenhado a partir das coordenadas dos polos (distância em linha reta até Campinas).
- Tipografia e ícones servidos pelo próprio site; Leaflet também. Nenhuma requisição a CDN para montar a página.
- Layout para celular em todas as telas, incluindo o simulador.

### Simulador

- Cantos do telhado arrastáveis no mapa satélite; clique duplo remove um canto.
- Botão "Usar minha localização".
- Camada de satélite reserva (Esri), acionada sozinha se a principal falhar.
- Orientação e inclinação podem ser informadas manualmente (configurações avançadas).
- Quando o telhado não comporta o sistema, é possível calcular o resultado só com os módulos que cabem.
- Financiamento com taxa, prazo, parcela financiada e inflação tarifária ajustáveis (antes fixos em 8% a.a., 8 anos e 6,5% a.a.).
- Novos indicadores: TIR, custo da energia solar por kWh, cobertura do consumo, balanço entre energia usada na hora, injetada e comprada da rede.
- Gráficos com leitura ao passar o mouse, tabela de dados e paleta verificada para daltonismo.
- Fluxo de caixa ano a ano com exportação em CSV.
- PDF de duas páginas, com acentos, gráfico mensal e tabela de fluxo de caixa.
- Envio do link da simulação por WhatsApp.

### Correções

- **Segurança:** endereços, nomes de superfícies, nomes de arquivo DXF e o conteúdo de links compartilhados eram inseridos na página sem escape. Um link `?sim=` montado por terceiros conseguia injetar HTML. Agora tudo é escapado e os valores do link são validados campo a campo.
- **Varinha mágica (foto de drone):** a detecção automática de contorno nunca retornava resultado, por um erro na simplificação do polígono. Corrigido.
- **Payback acima de 25 anos** aparecia como "25 anos". Agora é informado como "acima de 25 anos".
- **Perda por poeira:** o texto dizia 12% e a projeção usava 7%. Ficou 7% nos dois lugares (`MODEL_ASSUMPTIONS.soilingLoss`). Se o valor correto for outro, é uma linha em `src/engine/solarEngine.js`.
- "Reiniciar simulação" não limpava a medição por CAD nem a foto de drone.
- Ctrl+Z desfazia no mapa e na foto de drone ao mesmo tempo.
- A foto de drone não funcionava com toque (só mouse).
- Respostas antigas da busca de endereço podiam sobrescrever as mais novas.
- A tarifa digitada manualmente podia ser sobrescrita pela detecção automática do estado.
- Erros do campo "link ou coordenadas" não eram mostrados ao usuário.
- O texto do site dizia que a análise do telhado era feita "em Python"; ela roda no navegador. O servidor Python (`server.py`, `roof_analyzer.py`) não era chamado pelo site e não foi trazido para esta versão.

## Antes de adotar

1. **Leads.** O envio para a planilha só acontece nos domínios listados em `OFFICIAL_HOSTS` (`Solar/src/config.js`), hoje `gmcardoso09.github.io`. Em qualquer outro endereço, como esta demonstração, o PDF é gerado mas o contato não é enviado, e a página avisa isso. Se o site for para um domínio próprio, inclua-o na lista.
2. **Indexação.** Fora dos domínios oficiais a página se marca como `noindex`, para a demonstração não concorrer com o site real no Google.
3. **Imagem de compartilhamento.** A tag `og:image` em `Solar/index.html` aponta para a URL desta demonstração. Troque pelo endereço definitivo.
4. **Mapa satélite.** A camada principal continua sendo a do Google, acessada sem chave como no original. Esse uso não é coberto pelos termos do Google Maps e pode ser bloqueado; a camada Esri entra como reserva. Vale decidir se o definitivo será Esri ou uma chave oficial do Google.

## Estrutura

```
404.html                 redireciona endereços antigos sem "#"
index.html               redireciona para Solar/
Solar/
  index.html             página única (início, simulador, análise financeira)
  src/app.js             estado, cálculo, telas e eventos
  src/config.js          domínios oficiais, webhook de leads
  src/engine/            motor de dimensionamento e geometria solar
  src/components/        mapa, foto de drone, CAD, ilustração, gráficos
  src/ui/                roteador e efeitos da página inicial
  src/utils/             formatação, paleta, gerador de PDF
  src/styles/            base.css, landing.css, app.css
  assets/                fontes e imagens
  vendor/leaflet/        Leaflet 1.9.4
```

## Verificação

Testado em Chrome (1440 px e 390 px): carregamento sem erros de console, desenho de telhado no mapa, desfazer, alerta de área insuficiente, cálculo limitado ao telhado, validação do formulário, geração do PDF, link compartilhado, tentativa de injeção de HTML pelo link, rotas antigas, controles de financiamento, exportação CSV e menu no celular.

Não testado em aparelho físico (toque real) nem em Safari.
