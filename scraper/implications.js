import signatures from "./signatures.js";

// technology → what it cannot run without; only list relations that always hold,
// and only for rules strict enough that a false match would not drag in more false results
export const implications = {
  "WordPress": ["PHP"],
  "Drupal": ["PHP"],
  "Joomla": ["PHP"],
  "TYPO3": ["PHP"],
  "WooCommerce": ["WordPress"],
  "Magento": ["PHP"],
  "PrestaShop": ["PHP"],
  "OpenCart": ["PHP"],
  "Laravel": ["PHP"],
  "Elementor": ["WordPress"],
  "Next.js": ["React"],
  "Gatsby": ["React"],
  "Remix": ["React"],
  "Material UI": ["React"],
  "Nuxt.js": ["Vue.js"],
  "OpenResty": ["Nginx"],
};

const categories = new Map(signatures.map(({ name, category }) => [name, category]));

// adds implied technologies, following chains (WooCommerce → WordPress → PHP);
// technologies that were detected directly keep their own proof
export function addImplied(technologies) {
  const result = [...technologies];
  const names = new Set(result.map(({ name }) => name));
  // the loop also visits the entries pushed below, which is what follows the chains
  for (const { name } of result) {
    for (const implied of implications[name] || []) {
      if (names.has(implied)) continue;
      names.add(implied);
      result.push({ name: implied, category: categories.get(implied), proof: `implied by ${name}` });
    }
  }
  return result;
}
