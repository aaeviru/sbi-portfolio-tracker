function cleanCsvValue(value) {
  if (value == null) {
    return '';
  }

  value = String(value).trim();
  if (value == '--') {
    return '';
  }
  return value;
}

function normalizeDate(value) {
  value = cleanCsvValue(value);
  if (!value) {
    return '';
  }

  return value.replace(/\//g, '-');
}

function isValidDateText(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) {
    return false;
  }
  return !isNaN(new Date(value + 'T00:00:00Z').getTime());
}

module.exports = { cleanCsvValue, normalizeDate, isValidDateText };
