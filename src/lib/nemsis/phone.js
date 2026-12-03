/**
 * NEMSIS phone numbers (type PhoneNumber) must be 555-555-5555 or an international +number. People type them every
 * which way, so a US number with ten digits (or eleven starting with 1) is put in that form as it's typed; anything
 * else is left exactly as typed for the NEMSIS check to flag.
 */
export function nemsisPhone(text) {
  const value = String(text ?? "");
  if (value.trim().startsWith("+")) return value;
  let digits = value.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length !== 10) return value;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
}
