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

A página inicial é um dia de sol sobre uma maquete da propriedade. A rolagem move o sol e a câmera.

- **Maquete realista.** A propriedade (galpão com módulos no telhado, aviário, silo, caixa d'água, cafezal, poste com transformador, padrão de entrada) foi montada e renderizada no Blender, com traçado de raios (Cycles), sol na trajetória de Campinas no equinócio e modelos e texturas fotográficos da Poly Haven (licença CC0). O site mostra os quadros prontos, com fundo transparente, num canvas atrás do conteúdo (`src/ui/maquete.js`). Não há 3D em tempo real nem biblioteca gráfica: roda igual em qualquer aparelho.
- **Abertura.** Amanhece sobre a maquete. Ao rolar, o sol sobe, a câmera gira e chega ao telhado, e a ficha de pré-dimensionamento entra. Ao arrastar o valor da conta, os módulos aparecem ou somem no telhado na mesma quantidade da estimativa.
- **Como funciona (seção 04).** A antiga ilustração em SVG virou um percurso pela maquete: a câmera voa do telhado ao kit autolimpante, entra no galpão (string box, inversor, quadro), sai para o medidor e o poste, e termina à noite. Em cada parada os cabos reais ganham pulsos de energia (vermelho na corrente contínua, verde na alternada, azul quando a energia vem da rede). O botão Dia/Noite troca a hora em qualquer etapa e clicar num equipamento leva até ele.
- **Chamada final.** O dia termina: entardecer, luzes acendendo e noite.
- **Tema claro.** As seções que eram escuras passaram para papel claro. Só o rodapé continua escuro.
- **Projeção de 25 anos, diagnóstico, escopo e comparativo** mantêm as cenas ligadas à rolagem da versão anterior, agora no tema claro.
- **Navegação.** A barra some ao descer e volta ao subir. Um pequeno arco mostra a posição na página como hora do dia, entre o nascer e o pôr do sol calculados para Campinas na data de hoje.
- **Troca de tela.** O simulador e a análise financeira abrem em círculo a partir do ponto clicado.
- As antigas abas "Engenharia" e "Normas ABNT" viraram seções; os endereços `#/engenharia` e `#/normas` continuam funcionando.
- Tipografia, ícones, Leaflet e Lenis (rolagem suave, licença MIT) são servidos pelo próprio site. Nenhuma requisição a CDN para montar a página.

Quem ativa "reduzir movimento" no sistema recebe a mesma página sem cenas presas à rolagem, sem rolagem suave e sem a abertura; a maquete aparece em quadros parados e as etapas da seção 04 trocam por botões. Se as imagens da maquete não carregarem, a seção 04 volta a mostrar a ilustração em SVG.

**Peso.** Os quadros da maquete somam cerca de 6,7 MB em telas grandes e 2,7 MB em telas estreitas, carregados aos poucos, cada sequência quando entra em cena.

**Como a maquete foi feita.** Os scripts estão em `tools/maquete/`: `fetch-assets.mjs` baixa os modelos e texturas, `build.py` monta a cena no Blender 4.5, `render_final.py` renderiza os quadros e exporta as posições na tela (equipamentos, cabos, cantos dos módulos) e `convert-frames.mjs` converte para AVIF e WebP. Para mudar a propriedade (outro galpão, mais módulos, outra hora), edite `build.py` e renderize de novo.

### Logo (proposta)

O logo foi redesenhado como proposta: um sol com metade dos raios em folha, crescendo como broto, e metade em barra de módulo. Na assinatura grande (abertura e rodapé) ele ocupa o lugar da letra "o" de "AgroSol". A versão simplificada aparece na barra e no favicon. A marca é do autor do site; se não for adotada, basta restaurar o símbolo `i-logo` e os ícones em `assets/img/` do repositório original.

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
- **Estimativa ao vivo.** Uma faixa fixa mostra economia, potência e retorno desde a primeira etapa, calculados com o que já se sabe, e um indicador de precisão em três níveis (só a conta, telhado medido, parâmetros conferidos). Os números são os mesmos da etapa de resultados quando os dados são os mesmos.
- **Telhado em 3 cliques.** A ferramenta padrão de desenho cria um retângulo girado: dois cliques marcam um lado e o terceiro a largura, com medidas e área aparecendo durante o desenho. O modo canto a canto continua disponível para telhados irregulares.
- **"O que liga e quando".** No lugar de pedir o fator de simultaneidade como número, uma régua de 24 horas onde a pessoa marca os horários de uso, com um gráfico da geração solar sobre o consumo. O fator calculado alimenta o mesmo campo do motor (limitado à faixa de 20% a 85% que o simulador já usava) e pode ser sobreposto manualmente. Os atalhos de rotina (ordenha, horário comercial, irrigação noturna) são exemplos editáveis.
- **Etapa 4 enxuta.** Só a conta, o tipo de telhado e os horários ficam à vista; o resto está em "Ajustes técnicos", cada grupo mostrando o valor em uso e de onde veio.
- **Busca de endereço.** As sugestões enquanto digita passaram a vir do Photon (komoot); o Nominatim só é consultado na busca explícita, no máximo uma vez por segundo.

### Correções

- **Segurança:** endereços, nomes de superfícies, nomes de arquivo DXF e o conteúdo de links compartilhados eram inseridos na página sem escape. Um link `?sim=` montado por terceiros conseguia injetar HTML. Agora tudo é escapado e os valores do link são validados campo a campo.
- **Busca de endereço:** o site consultava o servidor público do Nominatim a cada tecla digitada, o que a política de uso dele proíbe e pode levar a bloqueio. Corrigido (ver acima).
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
4. **Maquete.** A propriedade da maquete é ilustrativa (um galpão de 24 × 10 m com aviário ao lado) e a luz é a do equinócio, não a da data do acesso. O telhado mostra até 157 módulos; acima disso a etiqueta traz o número certo, mas a imagem para no telhado cheio. Fora da vista do telhado (abertura, voos e noite) os quadros mostram sempre 32 módulos.
5. **Logo.** É uma proposta de redesenho (ver acima).
6. **Régua de horários.** Os exemplos de rotina e a parcela do consumo atribuída aos horários marcados (50%, 70% ou 90%) são pontos de partida do simulador, não medições. Vale conferir se fazem sentido para os clientes da região.
7. **Mapa satélite.** A camada principal continua sendo a do Google, acessada sem chave como no original. Esse uso não é coberto pelos termos do Google Maps e pode ser bloqueado; a camada Esri entra como reserva. Vale decidir se o definitivo será Esri ou uma chave oficial do Google.

## Estrutura

```
404.html                 redireciona endereços antigos sem "#"
index.html               redireciona para Solar/
tests/                   testes de lógica do simulador (node tests/simulador.test.mjs)
tools/maquete/           scripts que montam e renderizam a maquete no Blender
Solar/
  index.html             página única (início, simulador, análise financeira)
  src/app.js             estado, cálculo, telas e eventos
  src/config.js          domínios oficiais, webhook de leads
  src/engine/            motor de dimensionamento e geometria solar
  src/components/        mapa, foto de drone, CAD, ilustração, gráficos, régua de horários
  src/ui/router.js       rotas por hash e troca de tela
  src/ui/motion.js       rolagem suave, cenas ligadas à rolagem, títulos em linhas
  src/ui/landing.js      cenas da página inicial
  src/ui/maquete.js      reprodutor dos quadros da maquete, módulos ao vivo e pulsos de energia
  src/utils/             formatação, paleta, PDF, busca de endereço, geometria do telhado, perfil de uso
  src/styles/            base.css, landing.css, app.css
  assets/maquete/        quadros renderizados (l = telas grandes, s = telas estreitas) e frames.json
  assets/                fontes e imagens
  vendor/leaflet/        Leaflet 1.9.4
  vendor/lenis/          Lenis 1.3.30
```

## Verificação

Testado no Chrome, de 360 px a 1920 px de largura, com roteiros automáticos:

- **Página inicial (19 de 19):** sem rolagem lateral em cinco tamanhos de tela, maquete carregada, módulos do telhado acompanhando a conta, etapas da seção 04 trocando com a rolagem, botão Dia/Noite, clique num equipamento da maquete, chamada final à noite, troca de tela e volta, rota de seção, foco por teclado na ficha, página com "reduzir movimento" e console sem erros.
- **Simulador, roteiro geral (27 de 29):** desenho de telhado, desfazer, alerta de área insuficiente, cálculo limitado ao telhado, formulário, PDF, link compartilhado, tentativa de injeção de HTML pelo link, rotas antigas, financiamento, CSV e menu no celular. As duas falhas são do próprio roteiro: ele espera "Jun" e a página mostra "JUN", e um passo herda o estado do teste anterior.
- **Simulador, funções novas (51 de 52):** busca de endereço com a rede simulada, retângulo em 3 cliques, estimativa ao vivo igual à da etapa 5, etapa 4 enxuta, régua de horários (mouse, teclado e toque), links antigos e novos. A falha é a linha de erro que aparece no console quando o roteiro simula a queda do serviço de endereços.
- **Lógica do simulador (12 de 12):** `node tests/simulador.test.mjs`.

Não testado em aparelho físico (toque real), em Safari nem em Firefox. As animações foram conferidas por capturas de tela em vários pontos da rolagem, não assistidas em movimento. Os quadros da maquete são AVIF, com um conjunto menor em WebP para navegadores sem AVIF; esse caminho de reserva não foi exercitado em um navegador real.
