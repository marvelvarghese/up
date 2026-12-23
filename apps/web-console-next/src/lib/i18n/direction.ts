/** The direction a text is written in, by its first letter that has one; null when none has (a number, an emoji). */
export function textDirection(text: string): "rtl" | "ltr" | null {
  const letter = /\p{L}/u.exec(text.replace(/[\u2066-\u2069]/g, ""));
  if (!letter) return null;
  return /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u.test(letter[0]) ? "rtl" : "ltr";
}
