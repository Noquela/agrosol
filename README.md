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

### Página inicial

A página inicial foi desenhada em torno de uma ideia: ela é um dia de sol. A rolagem move o sol.

- **Cenário.** Um desenho em WebGL (`src/ui/landscape.js`, sem bibliotecas) mostra a usina em perspectiva, as serras, a fazenda e a rede elétrica. Amanhece na abertura e anoitece na chamada final. Sem WebGL, entra um fundo estático.
- **Abertura.** A tela se abre na linha do horizonte. Ao rolar, o sol nasce, o título sai linha a linha e a ficha de pré-dimensionamento sobe. A ficha calcula a economia com o mesmo motor do simulador.
- **Projeção de 25 anos.** A rolagem avança o tempo sobre a curva de saldo acumulado da estimativa: ano, saldo, economia e geração mudam junto, e o payback é marcado quando a curva cruza o zero.
- **Diagnóstico.** As três perdas correm em trilho horizontal. As barras do Fio B crescem, a poeira se acumula no módulo e as proteções entram conforme a rolagem.
- **Escopo técnico.** Os três blocos se empilham como cartões.
- **Como funciona.** A rolagem percorre o caminho da energia na ilustração, equipamento por equipamento, e termina com a operação à noite.
- **Navegação.** A barra some ao descer e volta ao subir. Um pequeno arco mostra a posição na página como hora do dia, entre o nascer e o pôr do sol calculados para Campinas na data de hoje.
- **Troca de tela.** O simulador e a análise financeira abrem em círculo a partir do ponto clicado.
- As antigas abas "Engenharia" e "Normas ABNT" viraram seções; os endereços `#/engenharia` e `#/normas` continuam funcionando.
- Tipografia, ícones, Leaflet e Lenis (rolagem suave, licença MIT) são servidos pelo próprio site. Nenhuma requisição a CDN para montar a página.

Quem ativa "reduzir movimento" no sistema recebe a mesma página sem cenas presas à rolagem, sem rolagem suave e sem a abertura. No celular, a abertura e o diagnóstico ficam em fluxo normal; a projeção de 25 anos continua presa à rolagem.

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
  src/ui/router.js       rotas por hash e troca de tela
  src/ui/motion.js       rolagem suave, cenas ligadas à rolagem, títulos em linhas
  src/ui/landing.js      cenas da página inicial
  src/ui/landscape.js    cenário WebGL do dia
  src/utils/             formatação, paleta, gerador de PDF
  src/styles/            base.css, landing.css, app.css
  assets/                fontes e imagens
  vendor/leaflet/        Leaflet 1.9.4
  vendor/lenis/          Lenis 1.3.30
```

## Verificação

Testado em Chrome, de 360 px a 1920 px de largura: carregamento sem erros de console, ausência de rolagem lateral, cada cena da página inicial em vários pontos da rolagem, troca de tela e volta, foco por teclado na ficha da abertura, página com "reduzir movimento", desenho de telhado no mapa, desfazer, alerta de área insuficiente, cálculo limitado ao telhado, validação do formulário, geração do PDF, link compartilhado, tentativa de injeção de HTML pelo link, rotas antigas, controles de financiamento, exportação CSV e menu no celular.

Não testado em aparelho físico (toque real), em Safari nem em Firefox. O desempenho do cenário WebGL foi medido só em placa de vídeo dedicada; em vídeo integrado ele reduz a própria resolução se a taxa de quadros cair, mas isso não foi medido.
