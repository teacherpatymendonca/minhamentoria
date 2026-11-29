/* Menu inferior do aluno. Usado por aluno.html (Exercises), home/journey/goals (app.html).
   Adulto: barra com 4 abas. Visual divertido (data-tema="infantil"): botão grande "Let's play!"
   com "My path" e "My stars". Só lê a URL (?codigo=) e a tag <html>; não depende de mais nada da página. */
(function(){
  // Com o link antigo (?codigo=) os links do menu levam o código; com a sessão aberta pelo e-mail, não precisam.
  var codigo;
  try{ codigo = new URLSearchParams(location.search).get('codigo'); }catch(e){}
  var q = codigo ? '?codigo=' + encodeURIComponent(codigo) : '';
  var caminho = location.pathname.replace(/\/+$/, '');
  var ativa = caminho === '/aluno' ? 'exercises' : caminho === '/home' ? 'home' : caminho === '/journey' ? 'journey' : caminho === '/goals' ? 'goals' : '';

  var svg = function(d){ return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'; };
  var ICONES = {
    home: svg('<path d="M3 11.5 12 4l9 7.5"/><path d="M5 10.5V20h14v-9.5"/><path d="M10 20v-5h4v5"/>'),
    exercises: svg('<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1z"/><path d="M14.5 6.5l3 3"/>'),
    journey: svg('<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h7a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h7"/>'),
    goals: svg('<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>')
  };
  var HREF = {
    home: '/home' + q,
    exercises: '/aluno' + q,
    journey: '/journey' + q,
    goals: '/goals' + q
  };

  var css = [
    'body.tem-menu{padding-bottom:calc(96px + env(safe-area-inset-bottom)) !important;}',
    '.menu-inferior{position:fixed; left:0; right:0; bottom:0; z-index:90; display:flex; justify-content:center; background:var(--amber-3,#eaeae9); border-top:1px solid var(--line,#d7c9c4); padding:8px 8px calc(8px + env(safe-area-inset-bottom)); box-shadow:0 -8px 22px -14px rgba(0,0,0,0.4);}',
    '.menu-lista{display:flex; align-items:stretch; width:100%; max-width:520px; gap:4px;}',
    '.menu-item{flex:1 1 0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:3px; min-height:52px; padding:6px 4px; border-radius:var(--raio-opcao,14px); text-decoration:none; color:var(--ink-amber,#670010); font-family:var(--font-label,sans-serif); font-weight:700; font-size:11px; line-height:1.1; opacity:0.78;}',
    '.menu-item svg{width:22px; height:22px;}',
    '.menu-item:hover{opacity:1;}',
    '.menu-item[aria-current="page"]{opacity:1; background:var(--amber-1,#f0d6d1);}',
    '.menu-item:focus-visible{outline:3px solid var(--amber-bold,#cb4c46); outline-offset:2px;}',
    '.menu-crianca .menu-lista{align-items:center; justify-content:center; gap:10px;}',
    '.menu-crianca .menu-item{flex:0 0 auto; min-width:76px;}',
    '.menu-crianca .menu-jogar{flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; gap:8px; margin-top:-22px; padding:16px 30px; border-radius:var(--raio-botao,999px); background:var(--amber-bold,#D2422E); color:var(--sobre-destaque,#fff); text-decoration:none; font-family:var(--font-display,sans-serif); font-weight:900; font-size:19px; line-height:1; box-shadow:0 6px 0 rgba(74,35,90,0.35), 0 12px 22px -10px rgba(0,0,0,0.5);}',
    '.menu-crianca .menu-jogar[aria-current="page"]{outline:3px solid var(--amber-1,#FFE9B3); outline-offset:2px;}',
    '.menu-crianca .menu-jogar:focus-visible{outline:3px solid var(--ink-amber,#4A235A); outline-offset:3px;}',
    '.menu-crianca .menu-jogar svg{width:24px; height:24px;}'
  ].join('\n');
  var estilo = document.createElement('style');
  estilo.id = 'menu-estilo';
  estilo.textContent = css;
  document.head.appendChild(estilo);

  var nav = null;
  function atual(id){ return ativa === id ? ' aria-current="page"' : ''; }

  function montar(){
    var crianca = document.documentElement.getAttribute('data-tema') === 'infantil';
    if(!nav){
      nav = document.createElement('nav');
      nav.className = 'menu-inferior';
      nav.setAttribute('aria-label', 'Main');
      document.body.appendChild(nav);
      document.body.classList.add('tem-menu');
    }
    nav.classList.toggle('menu-crianca', crianca);
    if(crianca){
      nav.innerHTML = '<div class="menu-lista">' +
        '<a class="menu-item" href="' + HREF.journey + '"' + atual('journey') + '>' + ICONES.journey + '<span>My path</span></a>' +
        '<a class="menu-jogar" href="' + HREF.exercises + '"' + atual('exercises') + '>' + ICONES.exercises + "<span>Let's play!</span></a>" +
        '<a class="menu-item" href="' + HREF.goals + '"' + atual('goals') + '>' + ICONES.goals + '<span>My stars</span></a>' +
        '</div>';
    } else {
      nav.innerHTML = '<div class="menu-lista">' +
        '<a class="menu-item" href="' + HREF.home + '"' + atual('home') + '>' + ICONES.home + '<span>Home</span></a>' +
        '<a class="menu-item" href="' + HREF.exercises + '"' + atual('exercises') + '>' + ICONES.exercises + '<span>Exercises</span></a>' +
        '<a class="menu-item" href="' + HREF.journey + '"' + atual('journey') + '>' + ICONES.journey + '<span>Journey</span></a>' +
        '<a class="menu-item" href="' + HREF.goals + '"' + atual('goals') + '>' + ICONES.goals + '<span>Goals</span></a>' +
        '</div>';
    }
  }

  montar();
  // O aluno pode trocar o visual (clássico x divertido) sem recarregar a página: refaz o menu.
  try{ new MutationObserver(montar).observe(document.documentElement, { attributes:true, attributeFilter:['data-tema'] }); }catch(e){}
})();
