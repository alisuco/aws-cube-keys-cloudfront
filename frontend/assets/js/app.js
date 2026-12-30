// =============================================================
// Cube Keys — front-end da loja headless
// Consome a API serverless (API Gateway → Lambda) pela mesma origem
// e integra autenticação real com o Amazon Cognito User Pool.
// =============================================================

// -------------------------------------------------------------
// UTILITÁRIOS
// -------------------------------------------------------------
const CART_KEY = 'cube_keys_cart';
const AUTH_USER_KEY = 'cube_keys_user';
const API_BASE_URL = (window.CUBE_API_BASE_URL || '').replace(/\/$/, '');

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const formatPrice = (value) => brl.format(value);
const effectivePrice = (item) => item.discountPrice || item.price;

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Configuração do Cognito Pool
function getCognitoPool() {
  const cfg = window.CUBE_COGNITO_CONFIG;
  if (!cfg || !window.AmazonCognitoIdentity) return null;
  return new AmazonCognitoIdentity.CognitoUserPool({
    UserPoolId: cfg.userPoolId,
    ClientId: cfg.clientId,
  });
}

function getAuthUser() {
  try {
    return JSON.parse(localStorage.getItem(AUTH_USER_KEY)) || null;
  } catch {
    return null;
  }
}

function setAuthUser(user) {
  localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
}

function clearAuthUser() {
  localStorage.removeItem(AUTH_USER_KEY);
}

// Verifica localmente se o idToken JWT já expirou (evita enviar token morto)
function isIdTokenExpired(idToken) {
  try {
    const payload = idToken.split('.')[1];
    if (!payload) return false;
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(escape(atob(base64)));
    const { exp } = JSON.parse(json);
    return typeof exp === 'number' && exp <= Math.floor(Date.now() / 1000) + 30;
  } catch {
    return false;
  }
}

function handleAuthExpired() {
  clearAuthUser();
  showToast('Sua sessão expirou. Faça login novamente para concluir a compra.', 'error');
  const error = new Error('Sessão expirada');
  error.status = 401;
  error.authExpired = true;
  return error;
}

// Chamada à API com tratamento de erro padronizado e envio de token JWT se disponível
async function api(path, options = {}) {
  if (!API_BASE_URL) {
    throw new Error('CUBE_API_BASE_URL nao configurada em assets/js/config.js');
  }
  const headers = options.headers || {};
  const user = getAuthUser();
  if (user && user.idToken) {
    if (isIdTokenExpired(user.idToken)) throw handleAuthExpired();
    headers['Authorization'] = `Bearer ${user.idToken}`;
  }
  options.headers = headers;

  const response = await fetch(`${API_BASE_URL}/api${path}`, options);
  if (!response.ok) {
    if (response.status === 401) throw handleAuthExpired();
    const error = new Error(`Erro ${response.status} em ${path}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

// Mensagens na tela (substitui os alert())
function showToast(message, type = 'success') {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.setAttribute('role', 'status');
    container.setAttribute('aria-live', 'polite');
    Object.assign(container.style, {
      position: 'fixed',
      right: '20px',
      bottom: '20px',
      display: 'flex',
      flexDirection: 'column',
      gap: '10px',
      zIndex: '1000',
    });
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.textContent = message;
  Object.assign(toast.style, {
    background: type === 'error' ? '#ef4444' : '#1e293b',
    color: '#f8fafc',
    border: `1px solid ${type === 'error' ? '#ef4444' : '#00f2fe'}`,
    borderRadius: '8px',
    padding: '12px 18px',
    boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
    maxWidth: '320px',
  });
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

// -------------------------------------------------------------
// CARRINHO (localStorage)
// -------------------------------------------------------------
function getCart() {
  try {
    return JSON.parse(localStorage.getItem(CART_KEY)) || [];
  } catch {
    return [];
  }
}

function saveCart(cart) {
  localStorage.setItem(CART_KEY, JSON.stringify(cart));
  updateCartCount();
}

function clearCart() {
  localStorage.removeItem(CART_KEY);
  updateCartCount();
}

function updateCartCount() {
  const count = getCart().length;
  document.querySelectorAll('#cart-count').forEach((el) => {
    el.textContent = count;
  });
}

function updateAuthNav() {
  const link = document.getElementById('auth-nav-link');
  if (!link) return;
  const user = getAuthUser();
  if (user) {
    link.textContent = 'Sair';
    link.href = '#';
    link.onclick = (e) => {
      e.preventDefault();
      clearAuthUser();
      showToast('Você saiu da conta.');
      updateAuthNav();
      window.location.href = '../index.html';
    };
  } else {
    link.textContent = 'Entrar';
    const inPages = window.location.pathname.includes('/pages/');
    link.href = inPages ? 'login.html' : 'pages/login.html';
    link.onclick = null;
  }
}

function addProductToCart(product) {
  const cart = getCart();
  cart.push({
    id: product.id,
    title: product.title,
    platform: product.platform,
    price: product.price,
    discountPrice: product.discountPrice,
  });
  saveCart(cart);
  showToast(`"${product.title}" foi adicionado ao carrinho!`);
}

// -------------------------------------------------------------
// TELA 1: HOME (index.html)
// -------------------------------------------------------------
async function initHome() {
  const productsGrid = document.getElementById('products-grid');
  if (!productsGrid) return;

  const searchInput = document.getElementById('search-input');
  const categoryFilter = document.getElementById('category-filter');
  let allProducts = [];
  let currentProducts = [];
  let searchTimer = null;
  let searchRequestId = 0;

  try {
    allProducts = await api('/products');
    currentProducts = allProducts;
    renderProducts(allProducts);

    // Preencher filtro de categorias dinamicamente
    const categories = [...new Set(allProducts.map(p => p.category).filter(Boolean))].sort();
    categoryFilter.innerHTML = '<option value="todos">Todas as Categorias</option>' +
      categories.map(c => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join("");
  } catch (error) {
    console.error(error);
    productsGrid.innerHTML =
      '<p style="color: #ef4444; grid-column: 1/-1; text-align: center;">Erro ao carregar o catálogo.</p>';
  }

  function renderProducts(products) {
    currentProducts = products;
    productsGrid.innerHTML = '';
    if (products.length === 0) {
      productsGrid.innerHTML =
        '<p style="color: var(--text-muted); grid-column: 1/-1; text-align: center;">Nenhum jogo encontrado.</p>';
      return;
    }

    products.forEach((product) => {
      const card = document.createElement('div');
      card.className = 'card';
      const pageLink = product.url || `pages/produto.html?id=${encodeURIComponent(product.id)}`;

      card.innerHTML = `
        ${product.image ? `<a href="${pageLink}"><img src="${esc(product.image)}" alt="${esc(product.imageAlt || product.title)}" loading="lazy" onerror="this.style.display='none'"></a>` : `<div class="card-image-placeholder" style="grid-column: 1/-1; text-align: center; color: var(--text-muted); font-size: 0.9rem; padding: 1rem;">Sem capa disponível</div>`}
        <div class="card-content">
          <span class="card-tag">${esc(product.category)} • ${esc(product.platform)}</span>
          <h3><a href="${pageLink}" style="color: inherit; text-decoration: none;">${esc(product.title)}</a></h3>
          <p>${esc(product.descriptionRich || product.description)}</p>
          <div class="card-footer">
            <span class="price">${formatPrice(effectivePrice(product))}</span>
            <button class="btn-buy" data-id="${esc(product.id)}">Adicionar</button>
          </div>
        </div>
      `;
      productsGrid.appendChild(card);
    });
  }

  productsGrid.addEventListener('click', (event) => {
    const button = event.target.closest('.btn-buy');
    if (!button) return;
    const product = currentProducts.find((p) => String(p.id) === String(button.dataset.id))
      || allProducts.find((p) => String(p.id) === String(button.dataset.id));
    if (product) addProductToCart(product);
  });

  function applyLocalFilters() {
    const term = searchInput.value.toLowerCase().trim();
    const cat = categoryFilter.value;
    const filtered = allProducts.filter((p) => {
      const matchTerm =
        !term ||
        p.title.toLowerCase().includes(term) ||
        (p.description || '').toLowerCase().includes(term) ||
        (p.descriptionRich || '').toLowerCase().includes(term) ||
        (p.category || '').toLowerCase().includes(term);
      const matchCat = cat === 'todos' || p.category === cat;
      return matchTerm && matchCat;
    });
    renderProducts(filtered);
  }

  async function applySemanticSearch() {
    const term = searchInput.value.trim();
    const cat = categoryFilter.value;
    if (term.length < 3) {
      applyLocalFilters();
      return;
    }

    const reqId = ++searchRequestId;
    productsGrid.innerHTML = '<div class="search-loading" aria-label="Carregando"><span></span><span></span><span></span></div>';
    try {
      const data = await api('/search', {
        method: 'POST',
        body: JSON.stringify({ query: term }),
      });
      if (reqId !== searchRequestId) return;
      if (searchInput.value.trim() !== term) {
        applyLocalFilters();
        return;
      }
      let results = (data.results || []).map(({ score, ...p }) => p);
      const activeCat = categoryFilter.value;
      if (activeCat !== 'todos') results = results.filter((p) => p.category === activeCat);
      renderProducts(results);
    } catch (err) {
      if (reqId !== searchRequestId) return;
      console.warn('Busca semântica falhou, usando filtro local:', err);
      applyLocalFilters();
    }
  }

  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const term = searchInput.value.trim();
    if (term.length < 3) {
      searchRequestId++; // invalida respostas semânticas em voo
      applyLocalFilters();
      return;
    }
    searchTimer = setTimeout(applySemanticSearch, 450);
  });
  categoryFilter.addEventListener('change', () => {
    clearTimeout(searchTimer);
    const term = searchInput.value.trim();
    if (term.length >= 3) applySemanticSearch();
    else {
      searchRequestId++;
      applyLocalFilters();
    }
  });
}

// -------------------------------------------------------------
// DETALHES DO PRODUTO (pages/produto.html)
// -------------------------------------------------------------
async function initProduto() {
  const container = document.getElementById('product-detail-container');
  if (!container) return;

  const urlParams = new URLSearchParams(window.location.search);
  const productId = parseInt(urlParams.get('id'), 10);

  if (!productId) {
    window.location.href = '../index.html';
    return;
  }

  try {
    let product;
    try {
      product = await api(`/products/${productId}`);
    } catch (error) {
      if (error.status === 404) {
        container.innerHTML =
          '<p style="color: var(--text-muted); text-align: center;">Jogo não encontrado.</p>';
        return;
      }
      throw error;
    }

    container.innerHTML = `
      <div class="product-detail-img">
        <img src="${esc(product.image)}" alt="${esc(product.title)}">
      </div>
      <div class="product-detail-info">
        <h2>${esc(product.title)}</h2>
        <div class="tags-box">
          <span class="card-tag">${esc(product.category)}</span>
          <span class="card-tag" style="background-color: #0284c7;">Plataforma: ${esc(product.platform)}</span>
        </div>
        <p class="description">${esc(product.description)}</p>

        <div class="product-detail-price-box">
          <div>
            <span class="price-label">Preço Digital:</span>
            <div class="price-value">${formatPrice(effectivePrice(product))}</div>
          </div>
          <button id="add-detail-btn" class="btn-primary" style="padding: 12px 24px; font-size: 1.1rem;">
            Adicionar ao Carrinho
          </button>
        </div>

        <a href="../index.html" class="btn-secondary">← Voltar para a Loja</a>
      </div>

      ${product.trailer ? `
        <div class="product-trailer-box">
          <h3 class="product-trailer-title">Trailer Oficial</h3>
          <div class="product-trailer-frame">
            ${(String(product.trailer).startsWith('http'))
              ? `<video controls preload="metadata" poster="${esc(product.image || '')}" style="width:100%;height:100%;border:0;">
                   <source src="${esc(product.trailer)}" type="video/mp4">
                   Seu navegador não suporta vídeo.
                 </video>`
              : `<iframe
                  src="https://www.youtube.com/embed/${encodeURIComponent(product.trailer)}"
                  title="Trailer de ${esc(product.title)}"
                  frameborder="0"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowfullscreen
                  loading="lazy"></iframe>`}
          </div>
        </div>
      ` : ''}
    `;

    // JSON-LD (GEO) para pagina de produto — atributos fiéis ao catalogo
    try {
      const additionalProperty = [
        { '@type': 'PropertyValue', name: 'Categoria', value: String(product.category || '') },
        { '@type': 'PropertyValue', name: 'Plataforma de ativação', value: String(product.platform || '') }
      ];
      if (product.steamAppId != null) {
        additionalProperty.push({ '@type': 'PropertyValue', name: 'App ID Steam', value: String(product.steamAppId) });
      }
      const ld = {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: product.title,
        sku: `CK-${product.steamAppId || product.id}`,
        description: product.descriptionRich || product.description,
        image: product.image,
        category: product.category,
        additionalProperty,
        offers: {
          '@type': 'Offer',
          url: window.location.href,
          priceCurrency: 'BRL',
          price: Number(effectivePrice(product)).toFixed(2),
          availability: 'https://schema.org/InStock',
          itemCondition: 'https://schema.org/NewCondition'
        }
      };
      const existing = document.getElementById('product-jsonld');
      if (existing) existing.remove();
      const script = document.createElement('script');
      script.type = 'application/ld+json';
      script.id = 'product-jsonld';
      script.textContent = JSON.stringify(ld);
      document.head.appendChild(script);
    } catch (_) {}

    document.getElementById('add-detail-btn').addEventListener('click', () => {
      addProductToCart(product);
    });
  } catch (error) {
    console.error(error);
    container.innerHTML =
      '<p style="color: #ef4444; text-align: center;">Erro ao carregar detalhes do jogo.</p>';
  }
}

// -------------------------------------------------------------
// TELA 2: CARRINHO (pages/carrinho.html)
// -------------------------------------------------------------
function initCarrinho() {
  const cartItemsList = document.getElementById('cart-items');
  if (!cartItemsList) return;

  const cartTotal = document.getElementById('cart-total');

  function renderCartPage() {
    const cart = getCart();
    cartItemsList.innerHTML = '';

    if (cart.length === 0) {
      cartItemsList.innerHTML =
        '<p style="color: var(--text-muted); text-align: center;">Seu carrinho está vazio.</p>';
      cartTotal.textContent = formatPrice(0);
      return;
    }

    let total = 0;
    cart.forEach((item, index) => {
      const price = effectivePrice(item);
      total += price;

      const itemRow = document.createElement('div');
      itemRow.className = 'cart-item-row';
      itemRow.innerHTML = `
        <div>
          <strong>${esc(item.title)}</strong> (${esc(item.platform)})
          <div style="color: var(--price-color); font-weight: bold;">${formatPrice(price)}</div>
        </div>
        <button class="btn-secondary" data-index="${index}">Remover</button>
      `;
      cartItemsList.appendChild(itemRow);
    });

    cartTotal.textContent = formatPrice(total);
  }

  cartItemsList.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-index]');
    if (!button) return;
    const cart = getCart();
    cart.splice(Number(button.dataset.index), 1);
    saveCart(cart);
    renderCartPage();
  });

  renderCartPage();
}

// -------------------------------------------------------------
// TELA 3: CHECKOUT (pages/checkout.html)
// -------------------------------------------------------------
function renderOrderStatus(container, order) {
  if (order.status === 'COMPLETED') {
    const keys = (order.items || [])
      .map(
        (item) => `
          <li style="margin: 8px 0;">
            🎮 <strong>${esc(item.title)}</strong> (${esc(item.platform)})<br>
            <code>${esc(item.key)}</code>
          </li>`
      )
      .join('');
    container.innerHTML = `
      <div class="checkout-form-card">
        <h3>Compra finalizada!</h3>
        <p>Pedido <code>${esc(order.orderId)}</code>. Guarde suas chaves em local seguro.</p>
        <ul style="list-style: none; padding: 0;">${keys}</ul>
        <a href="../index.html" class="btn-secondary">← Voltar para a Loja</a>
      </div>`;
    return;
  }

  if (order.status === 'FAILED') {
    container.innerHTML = `
      <div class="checkout-form-card">
        <h3 style="color: #ef4444;">Não foi possível concluir o pedido</h3>
        <p>Pedido <code>${esc(order.orderId)}</code>. Tente novamente em instantes.</p>
        <a href="carrinho.html" class="btn-secondary">← Voltar ao Carrinho</a>
      </div>`;
    return;
  }

  container.innerHTML = `
    <div class="checkout-form-card">
      <h3>Processando seu pedido...</h3>
      <p>Pedido <code>${esc(order.orderId)}</code>. Estamos gerando as suas chaves.</p>
    </div>`;
}

function pollOrder(orderId, container) {
  const MAX_ATTEMPTS = 20;
  const INTERVAL_MS = 2000;
  let attempts = 0;

  async function check() {
    attempts += 1;
    try {
      const order = await api(`/orders/${encodeURIComponent(orderId)}`);
      renderOrderStatus(container, order);
      if (order.status === 'COMPLETED' || order.status === 'FAILED') return;
    } catch (error) {
      console.error(error);
    }

    if (attempts >= MAX_ATTEMPTS) {
      container.innerHTML = `
        <div class="checkout-form-card">
          <h3>Seu pedido está demorando mais que o normal</h3>
          <p>Guarde o número do pedido <code>${esc(orderId)}</code>. Você poderá consultar as chaves quando o processamento terminar.</p>
          <a href="../index.html" class="btn-secondary">← Voltar para a Loja</a>
        </div>`;
      return;
    }
    setTimeout(check, INTERVAL_MS);
  }

  check();
}

function initCheckout() {
  const checkoutForm = document.getElementById('checkout-page-form');
  if (!checkoutForm) return;

  const container = checkoutForm.closest('.checkout-container');

  const user = getAuthUser();
  if (!user) {
    const inPages = window.location.pathname.includes('/pages/');
    const loginUrl = inPages ? 'login.html?next=checkout.html' : 'pages/login.html?next=checkout.html';
    window.location.href = loginUrl;
    return;
  }

  const cart = getCart();

  if (cart.length === 0) {
    container.innerHTML = `
      <div class="checkout-form-card">
        <h3>Seu carrinho está vazio</h3>
        <p>Adicione pelo menos um jogo antes de finalizar a compra.</p>
        <a href="../index.html" class="btn-secondary">← Ir para a Loja</a>
      </div>`;
    return;
  }

  const itemsPreview = document.getElementById('checkout-items-preview');
  const checkoutTotal = document.getElementById('checkout-total');

  let total = 0;
  itemsPreview.innerHTML = '';
  cart.forEach((item) => {
    const price = effectivePrice(item);
    total += price;
    const p = document.createElement('p');
    p.style.margin = '4px 0';
    p.innerHTML = `• ${esc(item.title)} - <span style="color: var(--price-color);">${formatPrice(price)}</span>`;
    itemsPreview.appendChild(p);
  });
  checkoutTotal.textContent = formatPrice(total);

  const nameEl = document.getElementById('name');
  if (nameEl && user.name) nameEl.value = user.name;

  checkoutForm.addEventListener('submit', async (e) => {
    e.preventDefault();

    const submitButton = checkoutForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    submitButton.textContent = 'Enviando pedido...';

    try {
      const { orderId } = await api('/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer: {
            name: document.getElementById('name').value.trim(),
            email: user.email,
          },
          paymentMethod: document.getElementById('payment').value,
          items: cart.map((item) => item.id),
        }),
      });

      clearCart();
      renderOrderStatus(container, { orderId, status: 'PENDING' });
      pollOrder(orderId, container);
    } catch (error) {
      console.error(error);
      if (error.authExpired) {
        const inPages = window.location.pathname.includes('/pages/');
        window.location.href = inPages
          ? 'login.html?next=checkout.html'
          : 'pages/login.html?next=checkout.html';
        return;
      }
      showToast('Não foi possível criar o pedido. Tente novamente.', 'error');
      submitButton.disabled = false;
      submitButton.textContent = 'Finalizar Compra e Gerar Chaves';
    }
  });
}

// -------------------------------------------------------------
// AUTENTICAÇÃO REAL COM AMAZON COGNITO
// -------------------------------------------------------------
function initLogin() {
  const form = document.getElementById('login-form');
  if (!form) return;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;

    const userPool = getCognitoPool();
    if (!userPool) {
      showToast('Cognito não configurado.', 'error');
      return;
    }

    const authData = {
      Username: email,
      Password: password,
    };
    const authDetails = new AmazonCognitoIdentity.AuthenticationDetails(authData);
    const userData = {
      Username: email,
      Pool: userPool,
    };
    const cognitoUser = new AmazonCognitoIdentity.CognitoUser(userData);

    cognitoUser.authenticateUser(authDetails, {
      onSuccess: (result) => {
        const idToken = result.getIdToken().getJwtToken();
        const payload = result.getIdToken().payload;
        const name = payload.name || email.split('@')[0];

        setAuthUser({
          name,
          email,
          idToken,
        });

        showToast(`Bem-vindo(a), ${name}!`);
        const params = new URLSearchParams(window.location.search);
        const next = params.get('next');
        if (next && next === 'checkout.html') {
          window.location.href = 'checkout.html';
        } else {
          window.location.href = '../index.html';
        }
      },
      onFailure: (err) => {
        console.error(err);
        if (err.code === 'UserNotConfirmedException') {
          showToast('Sua conta ainda não foi confirmada. Verifique seu e-mail.', 'error');
          setTimeout(() => {
            window.location.href = `confirmar.html?email=${encodeURIComponent(email)}`;
          }, 1500);
          return;
        }
        showToast(err.message || 'Falha ao autenticar.', 'error');
      },
    });
  });
}

function isStrongPassword(password) {
  return (
    password.length >= 12 &&
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password) &&
    /[0-9]/.test(password) &&
    /[^A-Za-z0-9]/.test(password)
  );
}

function initSignup() {
  const form = document.getElementById('signup-form');
  if (!form) return;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('signup-name').value.trim();
    const email = document.getElementById('signup-email').value.trim();
    const password = document.getElementById('signup-password').value;
    const password2 = document.getElementById('signup-password2').value;

    if (password !== password2) {
      showToast('As senhas não conferem.', 'error');
      return;
    }
    if (!isStrongPassword(password)) {
      showToast('A senha deve ter no mínimo 12 caracteres, com letra maiúscula, minúscula, número e símbolo.', 'error');
      return;
    }

    const userPool = getCognitoPool();
    if (!userPool) {
      showToast('Cognito não configurado.', 'error');
      return;
    }

    const attributeList = [
      new AmazonCognitoIdentity.CognitoUserAttribute({ Name: 'name', Value: name }),
      new AmazonCognitoIdentity.CognitoUserAttribute({ Name: 'email', Value: email }),
    ];

    userPool.signUp(email, password, attributeList, null, (err, result) => {
      if (err) {
        console.error(err);
        showToast(err.message || 'Erro ao criar conta.', 'error');
        return;
      }

      showToast('Conta criada! Verifique seu e-mail para o código de confirmação.');
      setTimeout(() => {
        window.location.href = `confirmar.html?email=${encodeURIComponent(email)}`;
      }, 1500);
    });
  });
}

function initConfirm() {
  const form = document.getElementById('confirm-form');
  if (!form) return;

  const urlParams = new URLSearchParams(window.location.search);
  const emailParam = urlParams.get('email');
  const emailInput = document.getElementById('confirm-email');
  if (emailParam && emailInput) {
    emailInput.value = emailParam;
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = emailInput.value.trim();
    const code = document.getElementById('confirm-code').value.trim();

    const userPool = getCognitoPool();
    if (!userPool) {
      showToast('Cognito não configurado.', 'error');
      return;
    }

    const userData = {
      Username: email,
      Pool: userPool,
    };
    const cognitoUser = new AmazonCognitoIdentity.CognitoUser(userData);

    cognitoUser.confirmRegistration(code, true, (err, result) => {
      if (err) {
        console.error(err);
        showToast(err.message || 'Falha ao confirmar conta.', 'error');
        return;
      }

      showToast('Conta confirmada com sucesso! Faça login.');
      setTimeout(() => {
        window.location.href = 'login.html';
      }, 1500);
    });
  });

  const resendBtn = document.getElementById('resend-btn');
  if (resendBtn) {
    resendBtn.addEventListener('click', (e) => {
      e.preventDefault();
      const email = emailInput.value.trim();
      if (!email) {
        showToast('Informe o seu e-mail para reenviar o código.', 'error');
        return;
      }

      const userPool = getCognitoPool();
      if (!userPool) {
        showToast('Cognito não configurado.', 'error');
        return;
      }

      const userData = {
        Username: email,
        Pool: userPool,
      };
      const cognitoUser = new AmazonCognitoIdentity.CognitoUser(userData);

      cognitoUser.resendConfirmationCode((err, result) => {
        if (err) {
          console.error(err);
          showToast(err.message || 'Falha ao reenviar código.', 'error');
          return;
        }
        showToast('Novo código de confirmação enviado para o e-mail!');
      });
    });
  }
}

function initPasswordRecovery() {
  const requestForm = document.getElementById('recovery-request-form');
  const resetForm = document.getElementById('recovery-reset-form');
  if (!requestForm || !resetForm) return;

  const emailInput = document.getElementById('recovery-email');
  const emailDisplay = document.getElementById('recovery-email-display');
  const resendBtn = document.getElementById('recovery-resend-btn');
  const sendBtn = document.getElementById('recovery-send-btn');
  const jsHint = document.getElementById('recovery-js-hint');
  if (sendBtn) sendBtn.disabled = false;
  if (jsHint) jsHint.style.display = 'none';

  function getCognitoUser(email) {
    const userPool = getCognitoPool();
    if (!userPool) {
      showToast('Cognito não configurado.', 'error');
      return null;
    }
    return new AmazonCognitoIdentity.CognitoUser({ Username: email, Pool: userPool });
  }

  function requestCode(email) {
    const cognitoUser = getCognitoUser(email);
    if (!cognitoUser) return;

    cognitoUser.forgotPassword({
      onFailure: (err) => {
        console.error(err);
        showToast(err.message || 'Falha ao enviar o código de recuperação.', 'error');
      },
      inputVerificationCode: () => {
        emailDisplay.textContent = email;
        requestForm.style.display = 'none';
        resetForm.style.display = 'block';
        showToast('Se o e-mail estiver cadastrado, você receberá um código de recuperação.');
      },
    });
  }

  requestForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = emailInput.value.trim();
    if (email) requestCode(email);
  });

  if (resendBtn) {
    resendBtn.addEventListener('click', () => {
      const email = emailInput.value.trim();
      if (email) requestCode(email);
    });
  }

  resetForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = emailInput.value.trim();
    const code = document.getElementById('recovery-code').value.trim();
    const password = document.getElementById('recovery-password').value;
    const password2 = document.getElementById('recovery-password2').value;

    if (password !== password2) {
      showToast('As senhas não conferem.', 'error');
      return;
    }
    if (!isStrongPassword(password)) {
      showToast('A senha deve ter no mínimo 12 caracteres, com letra maiúscula, minúscula, número e símbolo.', 'error');
      return;
    }

    const cognitoUser = getCognitoUser(email);
    if (!cognitoUser) return;

    cognitoUser.confirmPassword(code, password, {
      onSuccess: () => {
        showToast('Senha redefinida com sucesso! Faça login.');
        setTimeout(() => {
          window.location.href = 'login.html';
        }, 1500);
      },
      onFailure: (err) => {
        console.error(err);
        showToast(err.message || 'Falha ao redefinir a senha.', 'error');
      },
    });
  });
}

function initPasswordToggles() {
  document.querySelectorAll('.password-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-target');
      const input = document.getElementById(targetId);
      if (!input) return;

      const icon = btn.querySelector('i');
      if (input.type === 'password') {
        input.type = 'text';
        if (icon) { icon.classList.remove('fa-eye'); icon.classList.add('fa-eye-slash'); }
        btn.setAttribute('aria-label', 'Ocultar senha');
      } else {
        input.type = 'password';
        if (icon) { icon.classList.remove('fa-eye-slash'); icon.classList.add('fa-eye'); }
        btn.setAttribute('aria-label', 'Mostrar senha');
      }
    });
  });
}

// -------------------------------------------------------------
// Inicialização
// -------------------------------------------------------------

function initChavinhoWidget() {
  // evita duplicar
  if (document.querySelector('.chavinho-widget')) return;
  // não mostra na página dedicada de chat
  if (window.location.pathname.endsWith('/chat.html') || window.location.pathname.endsWith('chat.html')) return;

  const widget = document.createElement('div');
  widget.className = 'chavinho-widget';
  widget.innerHTML = `
    <button class="chavinho-launcher" type="button" aria-label="Abrir Chavinho">
      <span class="chat-fab-icon"><i class="fa-solid fa-comments" aria-hidden="true"></i></span>
      <span class="chat-fab-label">Chavinho</span>
    </button>
    <div class="chavinho-panel" role="dialog" aria-label="Chavinho assistente virtual">
      <div class="chavinho-panel-header">
        <div>
          <div class="chavinho-panel-title">Chavinho</div>
          <div class="chavinho-panel-sub">Assistente virtual da Cube Keys</div>
        </div>
        <button class="chavinho-close" type="button" aria-label="Minimizar">✕</button>
      </div>
      <div class="chavinho-messages">
        <div class="chavinho-msg bot">Olá! Eu sou o Chavinho. Como posso te ajudar a encontrar o jogo perfeito hoje?</div>
      </div>
      <div class="chavinho-input">
        <input type="text" placeholder="Digite sua mensagem..." />
        <button type="button">Enviar</button>
      </div>
    </div>
  `;
  document.body.appendChild(widget);

  const launcher = widget.querySelector('.chavinho-launcher');
  const closeBtn = widget.querySelector('.chavinho-close');
  const messages = widget.querySelector('.chavinho-messages');
  const input = widget.querySelector('.chavinho-input input');
  const sendBtn = widget.querySelector('.chavinho-input button');

  launcher.addEventListener('click', () => {
    widget.classList.remove('minimized');
    widget.classList.add('open');
    input.focus();
  });
  closeBtn.addEventListener('click', () => {
    widget.classList.remove('open');
    widget.classList.add('minimized');
  });

  function renderChatMarkdown(raw) {
    const escapeHtml = (s) => String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
    const inline = (s) => escapeHtml(s)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
    const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n');
    let html = '';
    let inUl = false;
    let inOl = false;
    const closeLists = () => {
      if (inUl) { html += '</ul>'; inUl = false; }
      if (inOl) { html += '</ol>'; inOl = false; }
    };
    for (const line of lines) {
      const ul = line.match(/^\s*[-*]\s+(.*)$/);
      const ol = line.match(/^\s*\d+\.\s+(.*)$/);
      if (ul) {
        if (!inUl) { closeLists(); html += '<ul>'; inUl = true; }
        html += `<li>${inline(ul[1])}</li>`;
        continue;
      }
      if (ol) {
        if (!inOl) { closeLists(); html += '<ol>'; inOl = true; }
        html += `<li>${inline(ol[1])}</li>`;
        continue;
      }
      closeLists();
      if (line.trim() === '') {
        if (html && !html.endsWith('<br>')) html += '<br>';
      } else {
        html += `<p>${inline(line)}</p>`;
      }
    }
    closeLists();
    return html || '<p></p>';
  }

  function addMsg(text, who, opts = {}) {
    const div = document.createElement('div');
    div.className = 'chavinho-msg ' + who;
    if (opts.markdown) {
      div.innerHTML = renderChatMarkdown(text);
    } else {
      div.textContent = text;
    }
    messages.appendChild(div);
    messages.scrollTop = messages.scrollHeight;
    return div;
  }

  async function send() {
    const msg = input.value.trim();
    if (!msg) return;
    addMsg(msg, 'user');
    input.value = '';
    const loading = addMsg('Pensando...', 'bot');
    try {
      const baseUrl = window.CUBE_API_BASE_URL || window.location.origin;
      const resp = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: msg })
      });
      const data = await resp.json();
      const reply = resp.ok ? (data.reply || 'Sem resposta.') : (data.error || 'Erro ao responder.');
      loading.innerHTML = renderChatMarkdown(reply);
    } catch (e) {
      loading.textContent = 'Erro de conexão com o assistente.';
    }
    messages.scrollTop = messages.scrollHeight;
  }

  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
}

document.addEventListener('DOMContentLoaded', () => {
  updateCartCount();
  initChavinhoWidget();
  updateAuthNav();
  initHome();
  initProduto();
  initCarrinho();
  initCheckout();
  initLogin();
  initSignup();
  initConfirm();
  initPasswordRecovery();
  initPasswordToggles();
});
