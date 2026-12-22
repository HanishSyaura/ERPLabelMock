/**
 * The demo stories name their labels by a short key. The Art No / Part Code is
 * made by the system (customer code + running number), so a label is found by
 * its name; demo data loaded before that rule still has the key as its code.
 */
const NAMES: Record<string, string> = {
  "FG-10501": "Mango Juice 1L front label",
  "FG-10502": "Mango Juice 1L back label",
  "BP-PCM500": "Paracetamol 500mg bottle label",
  "KLC-ALOE200": "Aloe gel 200ml tube label",
  "MLG-DT100150": "Shipping label 100x150 DT blank",
  "FG-20101": "Chilli Sauce 340g front label",
  "FG-20302": "Cough Syrup 120ml label",
};
export const demoLabel = (key: string, name = NAMES[key]) => ({ OR: [{ productCode: key }, ...(name ? [{ name }] : [])] });
