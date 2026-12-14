import { getAllProducts, getHomepageConfig } from './api.js';

// ============ CATEGORY-TO-MAIN MAPPING ============

export const CATEGORY_TO_MAIN = {
  netflix:     ['Subscriptions'],
  spotify:     ['Subscriptions'],
  canva:       ['Subscriptions'],
  shahid:      ['Subscriptions'],
  capcut:      ['Subscriptions'],
  pc:          ['Games'],
  console:     ['Games'],
  mobile:      ['Games'],
  steam:       ['Games'],
  epic_games:  ['Games'],
  ea_games:    ['Games'],
  xbox_pc:     ['Games'],
  programming: ['Courses'],
  design:      ['Courses'],
  business:    ['Courses'],
  mobile_apps: ['Apps'],
  software:    ['Apps'],
};

export function getMainCategories(product) {
  if (!product) return [];
  if (Array.isArray(product.mainCategories) && product.mainCategories.length > 0) {
    return product.mainCategories;
  }
  const cat = String(product.category || getProductCategory(product)).toLowerCase();
  return CATEGORY_TO_MAIN[cat] || [];
}

// ============ CATALOG METADATA ============

export const CATALOG_METADATA = {
  // Main categories (used by /browse?category=games etc.)
  subscriptions: { title: 'Premium Subscriptions', subtitle: 'Netflix, Spotify, Canva, Shahid and more — delivered instantly' },
  games:         { title: 'Games & Digital Content', subtitle: 'PC, console, mobile games and gift cards at the best prices' },
  courses:       { title: 'Online Courses', subtitle: 'Learn programming, design and business from top platforms' },
  apps:          { title: 'Apps & Software', subtitle: 'Premium apps and software licenses for work and creativity' },
  // Subscriptions
  netflix:      { title: 'Netflix Subscriptions',   subtitle: 'Choose the perfect Netflix plan for your entertainment needs' },
  spotify:      { title: 'Spotify Subscriptions',   subtitle: 'Stream unlimited music and podcasts with Spotify Premium' },
  canva:        { title: 'Canva Subscriptions',     subtitle: 'Enjoy templates, AI tools, and design benefits with Canva Pro' },
  shahid:       { title: 'Shahid Subscriptions',    subtitle: 'Watch exclusive Arab shows and movies on Shahid Plus' },
  capcut:       { title: 'CapCut Subscriptions',    subtitle: 'Professional video editing with CapCut Pro' },
  // Games
  pc:           { title: 'PC Games',                subtitle: 'Choose from the best PC games and digital content' },
  console:      { title: 'Console Games',           subtitle: 'Browse console games for PlayStation and Xbox' },
  mobile:       { title: 'Mobile Games',            subtitle: 'Download premium mobile games' },
  steam:        { title: 'Steam Gift Cards',        subtitle: 'Enjoy premium games on Steam' },
  epic_games:   { title: 'Epic Games Store',        subtitle: 'Digital gift cards for Epic Games Store and free games' },
  ea_games:     { title: 'EA Play',                 subtitle: 'Access EA\'s extensive library of games with EA Play subscription' },
  xbox_pc:      { title: 'Xbox Game Pass PC',       subtitle: 'Access hundreds of games on PC with Xbox Game Pass' },
  // Courses
  programming:  { title: 'Programming Courses',     subtitle: 'Learn programming and development skills' },
  design:       { title: 'Design Courses',          subtitle: 'Master design tools and creativity' },
  business:     { title: 'Business Courses',        subtitle: 'Develop your business and leadership skills' },
  // Apps
  mobile_apps:  { title: 'Mobile Apps',             subtitle: 'Premium apps and gift cards for your phone' },
  software:     { title: 'Software',                subtitle: 'Premium software solutions for your computer' }
};

// ============ PRODUCT HELPERS ============

// Deterministic daily shuffle — stable within a page session, changes each day
function _seededShuffle(arr) {
  const seed = Math.floor(Date.now() / 86400000); // changes once per day
  const out  = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.abs(((seed * (i + 1) * 2654435761) >>> 0) % (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Get all popular products
export function getAllPopularProducts() {
  const allProducts = getAllProducts().filter(p => p && p.inStock !== false);
  if (allProducts.length === 0) return [];

  const featured = allProducts.filter(p => p.popular);
  // If the owner has not flagged anything as popular yet, show the catalog
  // instead of an empty homepage section.
  return _seededShuffle(featured.length > 0 ? featured : allProducts).slice(0, 8);
}

// Get all recommended products
export function getAllRecommendedProducts() {
  const allProducts = getAllProducts().filter(p => p && p.inStock !== false);
  if (allProducts.length === 0) return [];

  const featured = allProducts.filter(p => p.recommended);
  return _seededShuffle(featured.length > 0 ? featured : allProducts).slice(0, 8);
}

// ── Homepage manager resolution ─────────────────────────────────────────────
// Admin-managed lists take precedence; without a config (or for invalid lists)
// the legacy flag + daily-shuffle behaviour is preserved exactly.

const HERO_IDS_FALLBACK = [50, 60, 52];

function resolveIdList(ids) {
  if (!Array.isArray(ids)) return [];
  const byId = new Map(getAllProducts().map((p) => [String(p.id), p]));
  const out = [];
  for (const raw of ids) {
    const product = byId.get(String(raw));
    if (product && !out.some((p) => String(p.id) === String(product.id))) out.push(product);
  }
  return out;
}

export function getHomepagePopular(config = getHomepageConfig()) {
  if (config && Array.isArray(config.popular) && config.popular.length > 0) {
    const resolved = resolveIdList(config.popular);
    if (resolved.length > 0) return resolved.slice(0, 8);
  }
  return getAllPopularProducts();
}

export function getHomepageFeatured(config = getHomepageConfig()) {
  if (config && Array.isArray(config.featured) && config.featured.length > 0) {
    const resolved = resolveIdList(config.featured);
    if (resolved.length > 0) return resolved.slice(0, 8);
  }
  return getAllRecommendedProducts();
}

export function getHomepageHero(config = getHomepageConfig()) {
  let resolved = config && Array.isArray(config.hero) ? resolveIdList(config.hero) : [];
  if (resolved.length < 3) {
    const used = new Set(resolved.map((p) => String(p.id)));
    const pool = resolveIdList(HERO_IDS_FALLBACK)
      .concat(getAllPopularProducts())
      .filter((p) => !used.has(String(p.id)));
    for (const product of pool) {
      if (resolved.length >= 3) break;
      used.add(String(product.id));
      resolved.push(product);
    }
  }
  return resolved.slice(0, 3);
}

// Get related products (same category or similar price range)
export function getRelatedProducts(productId, limit = 4) {
  const allProducts = getAllProducts();
  if (allProducts.length === 0) return [];

  const currentProduct = allProducts.find(p => String(p.id) === String(productId));
  if (!currentProduct) return [];

  return allProducts
    .filter(p => String(p.id) !== String(productId) && p.inStock !== false)
    .map(p => ({
      ...p,
      relevance: calculateRelevance(currentProduct, p)
    }))
    .sort((a, b) => b.relevance - a.relevance)
    .slice(0, limit);
}

function calculateRelevance(product1, product2) {
  let score = 0;

  // Same category gets highest score
  if (getProductCategory(product1) === getProductCategory(product2)) {
    score += 10;
  }

  // Similar price range
  const price1 = Number(product1.price) || 0;
  const price2 = Number(product2.price) || 0;
  const priceDiff = Math.abs(price1 - price2);
  const priceScore = Math.max(0, 5 - (priceDiff / 10));
  score += priceScore;

  // Same availability status
  if (product1.availability === product2.availability) {
    score += 2;
  }

  return score;
}

export function getProductCategory(product) {
  // Determine category based on product ID ranges
  if (product.id >= 1 && product.id < 10) return 'netflix';
  if (product.id >= 10 && product.id < 20) return 'spotify';
  if (product.id >= 20 && product.id < 30) return 'canva';
  if (product.id >= 30 && product.id < 40) return 'shahid';
  if (product.id >= 40 && product.id < 50) return 'capcut';
  if (product.id >= 50 && product.id < 60) return 'pc';
  if (product.id >= 60 && product.id < 70) return 'console';
  if (product.id >= 70 && product.id < 80) return 'mobile';
  if (product.id >= 80 && product.id < 90) return 'programming';
  if (product.id >= 90 && product.id < 100) return 'design';
  if (product.id >= 100 && product.id < 110) return 'business';
  if (product.id >= 120 && product.id < 130) return 'mobile_apps';
  if (product.id >= 130 && product.id < 140) return 'software';
  if (product.id >= 150 && product.id < 160) return 'steam';
  if (product.id >= 160 && product.id < 170) return 'epic_games';
  if (product.id >= 170 && product.id < 180) return 'ea_games';
  if (product.id >= 180) return 'xbox_pc';
  return 'unknown';
}

export function getProductBroadCategory(product) {
  // Use mainCategories if available (returns lowercase for filter matching)
  const mains = getMainCategories(product);
  if (mains.length > 0) {
    return mains[0].toLowerCase();
  }

  // Fallback: map detailed categories to broad categories
  const category = product.category || getProductCategory(product);
  
  if (['netflix', 'spotify', 'canva', 'shahid', 'capcut'].includes(category)) {
    return 'subscriptions';
  }
  if (['steam', 'epic_games', 'ea_games', 'xbox_pc', 'pc', 'console', 'mobile'].includes(category)) {
    return 'games';
  }
  if (['programming', 'design', 'business'].includes(category)) {
    return 'courses';
  }
  if (['mobile_apps', 'software'].includes(category)) {
    return 'apps';
  }
  return 'unknown';
}

export function sortProducts(products, sortType) {
  const sorted = [...products];
  
  switch(sortType) {
    case 'price-low':
      return sorted.sort((a, b) => a.price - b.price);
    case 'price-high':
      return sorted.sort((a, b) => b.price - a.price);
    case 'rating':
      return sorted.sort((a, b) => (b.rating || 0) - (a.rating || 0));
    case 'popular':
      return sorted.sort((a, b) => {
        if (a.popular === b.popular) return 0;
        return a.popular ? -1 : 1;
      });
    case 'relevance':
    default:
      return products;
  }
}
