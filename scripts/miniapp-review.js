'use strict';

// Keep pure metadata checks for archived submissions. Never load credentials.
function firstPage(pagePayload) {
  const pages = pagePayload.page_list || pagePayload.pageList || [];
  return pages.find(page => page === 'pages/index/index') || pages[0] || 'pages/index/index';
}

function firstCategory(categoryPayload) {
  const categories = categoryPayload.category_list || categoryPayload.categoryList || [];
  const category = categories[0] || {};
  return {
    first_class: category.first_class || category.firstClass || '',
    second_class: category.second_class || category.secondClass || '',
    first_id: category.first_id || category.firstId || 0,
    second_id: category.second_id || category.secondId || 0,
  };
}

function buildSubmitAuditPayload({ pagePayload, categoryPayload, tag = '教育,课程,题库', title = '格物工坊' }) {
  const page = firstPage(pagePayload || {});
  const category = firstCategory(categoryPayload || {});
  const item = {
    address: page,
    tag,
    title,
    ...category,
  };
  return { item_list: [item] };
}

function recordProductionRelease() {
  throw new Error('MINIAPP_RETIRED');
}
const recordProductionReleaseReceipt = recordProductionRelease;

async function main() {
  throw new Error('MINIAPP_RETIRED');
}

if (require.main === module) {
  main().catch(error => {
    console.error(error?.message || error);
    process.exit(1);
  });
}

module.exports = {
  buildSubmitAuditPayload,
  firstCategory,
  firstPage,
  recordProductionRelease,
  recordProductionReleaseReceipt,
};
