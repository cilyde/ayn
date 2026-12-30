/**
 * Phoneme inventory of the acoustic encoder (tilawa-hafs-v6-45) and the
 * devotional phrases that surround recitation but are not ayahs.
 */
export const INVENTORY_VERSION = "ref-v6-45";
export const TOKENS = "ءهعحغخقكجشيضلɫرʀنمتدطسزصثذظفبوŋɱaiuāīū§QTBJD";
export const PHRASES: { name: string; p: string }[] = [
  {
    "name": "istiadha",
    "p": "ءaعūذuبiلāهiمiنaشaيطāنiرaجīم"
  },
  {
    "name": "takbir",
    "p": "ءaلāهuءaكبaر"
  },
  {
    "name": "tasmi",
    "p": "سaمiعaلāهuلiمaنحaمiدaه"
  },
  {
    "name": "tahmid",
    "p": "رaبaنāوaلaكaلحaمد"
  },
  {
    "name": "ruku",
    "p": "سuبحāنaرaبiيaلعaظīم"
  },
  {
    "name": "sujud",
    "p": "سuبحāنaرaبiيaلءaعلā"
  },
  {
    "name": "taslim",
    "p": "ءaسaلāمuعaلaيكuموaرaحمaتuلāه"
  },
  {
    "name": "amin",
    "p": "ءāمīن"
  }
];
