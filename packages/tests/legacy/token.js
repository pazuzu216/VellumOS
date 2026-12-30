var TokenArray = [];
var TokenArrayName = [];

function AddToken() {
  return false;
}

function DelToken() {
  return false;
}

function GetToken(value) {
  return String(value || "");
}

function GetTokenEnd(value) {
  return String(value || "");
}

function RecurseTokens(value) {
  return String(value || "");
}

function processSuperToken(value) {
  return String(value || "");
}

function ResetProcessSuperToken() {}

function Null_Token(value) {
  return value === null || value === undefined || String(value).length === 0;
}

function alphanumeric(input) {
  return typeof input === "string" && /^[0-9a-zA-Z]+$/.test(input);
}
