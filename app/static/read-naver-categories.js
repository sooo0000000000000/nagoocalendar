(() => {
  if (location.origin !== "https://calendar.naver.com") return null;
  const fields = Array.from(document.querySelectorAll(".color_list input._category_name"))
    .filter(input => input.getClientRects().length);
  if (fields.length !== 35) return null;
  return fields.map(input => {
    const swatch = input.parentElement.querySelector("a._category_color");
    const hex = swatch?.className.match(/\bcalendar_color_([a-f0-9]{6})\b/i)?.[1];
    return {hex: hex?.toLowerCase(), name: input.value.trim()};
  });
})()
