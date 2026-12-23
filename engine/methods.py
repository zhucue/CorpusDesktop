"""Method appendix and references (contracts/p8.md §六). Pure functions: the API collects the facts.

build(data, style) → {"markdown", "citations"}; only the parts present in `data` are written.

data = {
  "corpora": [{name, language, documents, sentences, tokens, indexed_at (YYYY-MM-DD), meta: {license, attribution,
               source_url, version, languages}, builtin: bool, subcorpora: [{name, filter, documents, sentences, tokens}]}],
  "tools": {auto, whitespace, traditional, zh_dep, languages, conllu, jieba?, stanza?},
  "searches": [{query, conditions, counts?: {hits, sentences, documents, complete},
                searched_at?, error?}],
  "stats": [{method, params, scope, reference?, totals, columns: [key], created_at}],
  "layers": [{name, kind, label_set, labels, mode, annotators, items,
              agreement?: {kappa, alpha, n}, sample?: {search_number, n, seed, created_at},
              sample_summary?: {total_hits, sampled, reviewed, valid, rejected, labels: [{label, count, pct, ci_low,
              ci_high, estimate}]}}],
}
Scopes are display names (the API resolves them). Unknown parameters and totals are written as key=value. A search, a
statistic or a sample with outdated: true has no usable total. Old samples retain reviewed label counts.

Reference entries are a static table (no lookups); fields not known for certain are left out.
"""

import json
import re
from datetime import datetime

from engine.metrics import LABELS
from engine.nlp import lang_code
from engine.parsers.lines import LANGUAGES as LANGUAGE_NAMES
from engine.version import platform_version

STYLES = ("gbt7714", "apa")
OUTDATED = "旧版本结果，请重新检索或重算"
OUTDATED_SAMPLE = "旧版本结果，请重新检索并抽样"
PLATFORM_NAME = "语料检索、分析与标注研究平台"
PLATFORM_URL = "https://github.com/zhucue/CorpusDesktop"

# key: (sort key, in-text label, GB/T 7714-2015, APA 7th)
REFERENCES = {
    "church1990": (
        "Church 1990",
        "Church & Hanks 1990",
        (
            "CHURCH K W, HANKS P. Word association norms, mutual information, and lexicography[J]. "
            "Computational Linguistics, 1990, 16(1): 22-29."
        ),
        (
            "Church, K. W., & Hanks, P. (1990). Word association norms, mutual information, and lexicography. "
            "Computational Linguistics, 16(1), 22–29."
        ),
    ),
    "church1991": (
        "Church 1991",
        "Church et al. 1991",
        (
            "CHURCH K, GALE W, HANKS P, et al. Using statistics in lexical analysis[M]//ZERNIK U. Lexical "
            "acquisition: exploiting on-line resources to build a lexicon. Hillsdale: Lawrence Erlbaum Associates, "
            "1991: 115-164."
        ),
        (
            "Church, K., Gale, W., Hanks, P., & Hindle, D. (1991). Using statistics in lexical analysis. In U. Zernik "
            "(Ed.), Lexical acquisition: Exploiting on-line resources to build a lexicon (pp. 115–164). Lawrence "
            "Erlbaum Associates."
        ),
    ),
    "dunning1993": (
        "Dunning 1993",
        "Dunning 1993",
        (
            "DUNNING T. Accurate methods for the statistics of surprise and coincidence[J]. Computational "
            "Linguistics, 1993, 19(1): 61-74."
        ),
        (
            "Dunning, T. (1993). Accurate methods for the statistics of surprise and coincidence. Computational "
            "Linguistics, 19(1), 61–74."
        ),
    ),
    "rayson2000": (
        "Rayson 2000",
        "Rayson & Garside 2000",
        (
            "RAYSON P, GARSIDE R. Comparing corpora using frequency profiling[C]//Proceedings of the Workshop on "
            "Comparing Corpora. Hong Kong: Association for Computational Linguistics, 2000: 1-6."
        ),
        (
            "Rayson, P., & Garside, R. (2000). Comparing corpora using frequency profiling. In Proceedings of the "
            "Workshop on Comparing Corpora (pp. 1–6). Association for Computational Linguistics."
        ),
    ),
    "rychly2008": (
        "Rychly 2008",
        "Rychlý 2008",
        (
            "RYCHLÝ P. A lexicographer-friendly association score[C]//SOJKA P, HORÁK A. Proceedings of Recent "
            "Advances in Slavonic Natural Language Processing, RASLAN 2008. Brno: Masaryk University, 2008: 6-9."
        ),
        (
            "Rychlý, P. (2008). A lexicographer-friendly association score. In P. Sojka & A. Horák (Eds.), "
            "Proceedings of Recent Advances in Slavonic Natural Language Processing, RASLAN 2008 (pp. 6–9). "
            "Masaryk University."
        ),
    ),
    "oakes1998": (
        "Oakes 1998",
        "Oakes 1998",
        "OAKES M P. Statistics for corpus linguistics[M]. Edinburgh: Edinburgh University Press, 1998.",
        "Oakes, M. P. (1998). Statistics for corpus linguistics. Edinburgh University Press.",
    ),
    "gries2013": (
        "Gries 2013",
        "Gries 2013",
        (
            "GRIES S T. 50-something years of work on collocations: what is or should be next ...[J]. "
            "International Journal of Corpus Linguistics, 2013, 18(1): 137-166."
        ),
        (
            "Gries, S. Th. (2013). 50-something years of work on collocations: What is or should be next …. "
            "International Journal of Corpus Linguistics, 18(1), 137–166."
        ),
    ),
    "evert2005": (
        "Evert 2005",
        "Evert 2005",
        (
            "EVERT S. The statistics of word cooccurrences: word pairs and collocations[D]. Stuttgart: "
            "Universität Stuttgart, 2005."
        ),
        (
            "Evert, S. (2005). The statistics of word cooccurrences: Word pairs and collocations [Doctoral "
            "dissertation, Universität Stuttgart]."
        ),
    ),
    "hardie2014": (
        "Hardie 2014",
        "Hardie 2014",
        (
            "HARDIE A. Log Ratio – an informal introduction[EB/OL]. ESRC Centre for Corpus Approaches to Social "
            "Science (CASS), (2014-04-28). https://cass.lancs.ac.uk/log-ratio-an-informal-introduction/."
        ),
        (
            "Hardie, A. (2014, April 28). Log Ratio – an informal introduction. ESRC Centre for Corpus Approaches "
            "to Social Science (CASS). https://cass.lancs.ac.uk/log-ratio-an-informal-introduction/"
        ),
    ),
    "gabrielatos2012": (
        "Gabrielatos 2012",
        "Gabrielatos & Marchi 2012",
        (
            "GABRIELATOS C, MARCHI A. Keyness: appropriate metrics and practical issues[C]. CADS International "
            "Conference 2012. Bologna: University of Bologna, 2012."
        ),
        (
            "Gabrielatos, C., & Marchi, A. (2012). Keyness: Appropriate metrics and practical issues [Conference "
            "presentation]. CADS International Conference 2012, University of Bologna, Italy."
        ),
    ),
    "gries2008": (
        "Gries 2008",
        "Gries 2008",
        (
            "GRIES S T. Dispersions and adjusted frequencies in corpora[J]. International Journal of Corpus "
            "Linguistics, 2008, 13(4): 403-437."
        ),
        (
            "Gries, S. Th. (2008). Dispersions and adjusted frequencies in corpora. International Journal of "
            "Corpus Linguistics, 13(4), 403–437."
        ),
    ),
    "lijffijt2012": (
        "Lijffijt 2012",
        "Lijffijt & Gries 2012",
        (
            'LIJFFIJT J, GRIES S T. Correction to Stefan Th. Gries, "Dispersions and adjusted frequencies in '
            'corpora"[J]. International Journal of Corpus Linguistics, 2012, 17(1): 147-149.'
        ),
        (
            'Lijffijt, J., & Gries, S. Th. (2012). Correction to Stefan Th. Gries, "Dispersions and adjusted '
            'frequencies in corpora". International Journal of Corpus Linguistics, 17(1), 147–149.'
        ),
    ),
    "juilland1964": (
        "Juilland 1964",
        "Juilland & Chang-Rodríguez 1964",
        "JUILLAND A, CHANG-RODRÍGUEZ E. Frequency dictionary of Spanish words[M]. The Hague: Mouton, 1964.",
        "Juilland, A., & Chang-Rodríguez, E. (1964). Frequency dictionary of Spanish words. Mouton.",
    ),
    "bonferroni1936": (
        "Bonferroni 1936",
        "Bonferroni 1936",
        (
            "BONFERRONI C E. Teoria statistica delle classi e calcolo delle probabilità[J]. Pubblicazioni del R "
            "Istituto Superiore di Scienze Economiche e Commerciali di Firenze, 1936, 8: 1-62."
        ),
        (
            "Bonferroni, C. E. (1936). Teoria statistica delle classi e calcolo delle probabilità. Pubblicazioni "
            "del R Istituto Superiore di Scienze Economiche e Commerciali di Firenze, 8, 1–62."
        ),
    ),
    "wilson1927": (
        "Wilson 1927",
        "Wilson 1927",
        (
            "WILSON E B. Probable inference, the law of succession, and statistical inference[J]. Journal of the "
            "American Statistical Association, 1927, 22(158): 209-212."
        ),
        (
            "Wilson, E. B. (1927). Probable inference, the law of succession, and statistical inference. Journal "
            "of the American Statistical Association, 22(158), 209–212."
        ),
    ),
    "dice1945": (
        "Dice 1945",
        "Dice 1945",
        (
            "DICE L R. Measures of the amount of ecologic association between species[J]. Ecology, 1945, 26(3): "
            "297-302."
        ),
        (
            "Dice, L. R. (1945). Measures of the amount of ecologic association between species. Ecology, 26(3), "
            "297–302."
        ),
    ),
    "cohen1960": (
        "Cohen 1960",
        "Cohen 1960",
        (
            "COHEN J. A coefficient of agreement for nominal scales[J]. Educational and Psychological Measurement, "
            "1960, 20(1): 37-46."
        ),
        (
            "Cohen, J. (1960). A coefficient of agreement for nominal scales. Educational and Psychological "
            "Measurement, 20(1), 37–46."
        ),
    ),
    "krippendorff2004": (
        "Krippendorff 2004",
        "Krippendorff 2004",
        (
            "KRIPPENDORFF K. Content analysis: an introduction to its methodology[M]. 2nd ed. Thousand Oaks: Sage, "
            "2004."
        ),
        "Krippendorff, K. (2004). Content analysis: An introduction to its methodology (2nd ed.). Sage.",
    ),
    "qi2020": (
        "Qi 2020",
        "Qi et al. 2020",
        (
            "QI P, ZHANG Y, ZHANG Y, et al. Stanza: a Python natural language processing toolkit for many human "
            "languages[C]//Proceedings of the 58th Annual Meeting of the Association for Computational "
            "Linguistics: System Demonstrations. Association for Computational Linguistics, 2020: 101-108."
        ),
        (
            "Qi, P., Zhang, Y., Zhang, Y., Bolton, J., & Manning, C. D. (2020). Stanza: A Python natural language "
            "processing toolkit for many human languages. In Proceedings of the 58th Annual Meeting of the "
            "Association for Computational Linguistics: System Demonstrations (pp. 101–108). Association for "
            "Computational Linguistics."
        ),
    ),
    # P10 (contracts/p10.md §一~§五)
    "mccarthy2010": (
        "McCarthy 2010",
        "McCarthy & Jarvis 2010",
        (
            "MCCARTHY P M, JARVIS S. MTLD, vocd-D, and HD-D: a validation study of sophisticated approaches to "
            "lexical diversity assessment[J]. Behavior Research Methods, 2010, 42(2): 381-392."
        ),
        (
            "McCarthy, P. M., & Jarvis, S. (2010). MTLD, vocd-D, and HD-D: A validation study of sophisticated "
            "approaches to lexical diversity assessment. Behavior Research Methods, 42(2), 381–392."
        ),
    ),
    "ure1971": (
        "Ure 1971",
        "Ure 1971",
        (
            "URE J. Lexical density and register differentiation[M]//PERREN G E, TRIM J L M. Applications of "
            "linguistics: selected papers of the Second International Congress of Applied Linguistics, Cambridge "
            "1969. Cambridge: Cambridge University Press, 1971: 443-452."
        ),
        (
            "Ure, J. (1971). Lexical density and register differentiation. In G. E. Perren & J. L. M. Trim (Eds.), "
            "Applications of linguistics: Selected papers of the Second International Congress of Applied "
            "Linguistics, Cambridge 1969 (pp. 443–452). Cambridge University Press."
        ),
    ),
    "liu2008": (
        "Liu 2008",
        "Liu 2008",
        (
            "LIU H. Dependency distance as a metric of language comprehension difficulty[J]. Journal of "
            "Cognitive Science, 2008, 9(2): 159-191."
        ),
        (
            "Liu, H. (2008). Dependency distance as a metric of language comprehension difficulty. Journal of "
            "Cognitive Science, 9(2), 159–191."
        ),
    ),
    "flesch1948": (
        "Flesch 1948",
        "Flesch 1948",
        "FLESCH R. A new readability yardstick[J]. Journal of Applied Psychology, 1948, 32(3): 221-233.",
        "Flesch, R. (1948). A new readability yardstick. Journal of Applied Psychology, 32(3), 221–233.",
    ),
    "kincaid1975": (
        "Kincaid 1975",
        "Kincaid et al. 1975",
        (
            "KINCAID J P, FISHBURNE R P, ROGERS R L, et al. Derivation of new readability formulas (Automated "
            "Readability Index, Fog Count and Flesch Reading Ease Formula) for Navy enlisted personnel: Research "
            "Branch Report 8-75[R]. Millington, TN: Chief of Naval Technical Training, Naval Air Station Memphis, "
            "1975. https://apps.dtic.mil/sti/pdfs/ADA006655.pdf."
        ),
        (
            "Kincaid, J. P., Fishburne, R. P., Jr., Rogers, R. L., & Chissom, B. S. (1975). Derivation of new "
            "readability formulas (Automated Readability Index, Fog Count and Flesch Reading Ease Formula) for "
            "Navy enlisted personnel (Research Branch Report 8-75). Chief of Naval Technical Training, Naval Air "
            "Station Memphis. https://apps.dtic.mil/sti/pdfs/ADA006655.pdf"
        ),
    ),
    "mann1947": (
        "Mann 1947",
        "Mann & Whitney 1947",
        (
            "MANN H B, WHITNEY D R. On a test of whether one of two random variables is stochastically larger "
            "than the other[J]. The Annals of Mathematical Statistics, 1947, 18(1): 50-60."
        ),
        (
            "Mann, H. B., & Whitney, D. R. (1947). On a test of whether one of two random variables is "
            "stochastically larger than the other. The Annals of Mathematical Statistics, 18(1), 50–60."
        ),
    ),
    "spearman1904": (
        "Spearman 1904",
        "Spearman 1904",
        (
            "SPEARMAN C. The proof and measurement of association between two things[J]. The American Journal "
            "of Psychology, 1904, 15(1): 72-101."
        ),
        (
            "Spearman, C. (1904). The proof and measurement of association between two things. The American "
            "Journal of Psychology, 15(1), 72–101."
        ),
    ),
    "kilgarriff2004": (
        "Kilgarriff 2004",
        "Kilgarriff et al. 2004",
        (
            "KILGARRIFF A, RYCHLÝ P, SMRŽ P, et al. The Sketch Engine[C]//WILLIAMS G, VESSIER S. Proceedings of "
            "the 11th EURALEX International Congress. Lorient: Université de Bretagne-Sud, 2004: 105-116. "
            "https://euralex.org/publications/the-sketch-engine/."
        ),
        (
            "Kilgarriff, A., Rychlý, P., Smrž, P., & Tugwell, D. (2004). The Sketch Engine. In G. Williams & S. "
            "Vessier (Eds.), Proceedings of the 11th EURALEX International Congress (pp. 105–116). Université de "
            "Bretagne-Sud. https://euralex.org/publications/the-sketch-engine/"
        ),
    ),
    "kilgarriff2014": (
        "Kilgarriff 2014",
        "Kilgarriff et al. 2014",
        (
            "KILGARRIFF A, BAISA V, BUŠTA J, et al. The Sketch Engine: ten years on[J]. Lexicography, 2014, "
            "1(1): 7-36."
        ),
        (
            "Kilgarriff, A., Baisa, V., Bušta, J., Jakubíček, M., Kovář, V., Michelfeit, J., Rychlý, P., & "
            "Suchomel, V. (2014). The Sketch Engine: Ten years on. Lexicography, 1(1), 7–36."
        ),
    ),
    "browne2023": (
        "Browne 2023",
        "Browne, Culligan & Phillips 2023",
        (
            "BROWNE C, CULLIGAN B, PHILLIPS J. The New General Service List: version 1.2[EB/OL]. (2023-04)"
            "[2026-11-06]. https://www.newgeneralservicelist.com/new-general-service-list."
        ),
        (
            "Browne, C., Culligan, B., & Phillips, J. (2023). The New General Service List (Version 1.2) [Word "
            "list]. https://www.newgeneralservicelist.com/new-general-service-list"
        ),
    ),
    # word lists, collocates and n-grams (contracts/p13.md §八)
    "antconc": (
        "Anthony 2024",
        "Anthony 2024",
        (
            "ANTHONY L. AntConc: version 4.4[CP/OL]. Tokyo: Waseda University, 2024. "
            "https://www.laurenceanthony.net/software/antconc."
        ),
        (
            "Anthony, L. (2024). AntConc (Version 4.4) [Computer software]. Waseda University. "
            "https://www.laurenceanthony.net/software/antconc"
        ),
    ),
    "baker2009": (
        "Baker 2009",
        "Baker 2009",
        (
            "BAKER P. The BE06 Corpus of British English and recent language change[J]. "
            "International Journal of Corpus Linguistics, 2009, 14(3): 312-337."
        ),
        (
            "Baker, P. (2009). The BE06 Corpus of British English and recent language change. "
            "International Journal of Corpus Linguistics, 14(3), 312–337."
        ),
    ),
    "evert2004": (
        "Evert 2004",
        "Evert 2004",
        (
            "EVERT S. The statistics of word cooccurrences: word pairs and collocations[D]. Stuttgart: "
            "Universität Stuttgart, 2004."
        ),
        (
            "Evert, S. (2004). The statistics of word cooccurrences: Word pairs and collocations [Doctoral "
            "dissertation, Universität Stuttgart]."
        ),
    ),
}

# DOIs, appended as "DOI: …" (GB/T 7714) or "https://doi.org/…" (APA)
DOIS = {
    "rayson2000": "10.3115/1117729.1117730",
    "gries2008": "10.1075/ijcl.13.4.02gri",
    "gries2013": "10.1075/ijcl.18.1.09gri",
    "lijffijt2012": "10.1075/ijcl.17.1.08lij",
    "wilson1927": "10.1080/01621459.1927.10502953",
    "dice1945": "10.2307/1932409",
    "cohen1960": "10.1177/001316446002000104",
    "qi2020": "10.18653/v1/2020.acl-demos.14",
    "mccarthy2010": "10.3758/BRM.42.2.381",
    "liu2008": "10.17791/jcs.2008.9.2.159",
    "flesch1948": "10.1037/h0057532",
    "mann1947": "10.1214/aoms/1177730491",
    "spearman1904": "10.2307/1412159",
    "kilgarriff2014": "10.1007/s40607-014-0009-9",
    "baker2009": "10.1075/ijcl.14.3.02bak",
}


def reference(key, style):
    entry = REFERENCES[key][3 if style == "apa" else 2]
    doi = DOIS.get(key)
    if not doi:
        return entry
    return (
        f"{entry} https://doi.org/{doi}" if style == "apa" else f"{entry} DOI: {doi}."
    )


# metric key: (name, one-line formula, reference keys); order = order in the appendix
METRICS = {
    "per_million": ("每百万词", "f / N × 10⁶，N 为范围的总词数", ()),
    "ngram_per_million": (
        "每百万",
        "f / Nₙ × 10⁶，Nₙ = Σ max(0, 文档词数 − n + 1) 为范围的 n-gram 总数",
        (),
    ),
    "norm_range": ("NormRange", "NormRange = 文档数 / 范围文档总数", ()),
    "pct": ("占比", "该项命中频次 / 全部命中数 × 100%", ()),
    "part_range": ("部分数", "出现该项的部分数，及其占全部部分的百分比", ()),
    "dp": (
        "DP",
        "DP = ½ Σ|vᵢ − sᵢ|，vᵢ = fᵢ / f，sᵢ = 部分词数 / 范围词数；0 表示均匀，越大越集中",
        ("gries2008",),
    ),
    "dp_norm": ("DPnorm", "DPnorm = DP / (1 − min sᵢ)", ("lijffijt2012",)),
    "juilland_d": (
        "Juilland D",
        "D = 1 − CV / √(n − 1)，CV 为各部分相对频率 pᵢ = fᵢ / 部分词数 的变异系数，n 为部分数",
        ("juilland1964",),
    ),
    "ll4": (
        "四项式对数似然比",
        "LL = 2 Σ Oᵢⱼ ln(Oᵢⱼ / Eᵢⱼ)，2×2 列联表四格求和，Eᵢⱼ = Rᵢ · Cⱼ / N，Oᵢⱼ = 0 的项按 0 计",
        ("dunning1993", "evert2004"),
    ),
    "ll2": (
        "二项式对数似然比",
        "LL = 2 [O₁₁ ln(O₁₁ / E₁₁) + O₂₁ ln(O₂₁ / E₂₁)]，Oᵢⱼ = 0 的项按 0 计",
        ("dunning1993", "rayson2000"),
    ),
    "bonferroni": (
        "Bonferroni 校正",
        "自由度 1 的 χ² 分布上尾概率为 α/m 的临界值（即 1 − α/m 分位数），LL ≥ 临界值的行保留",
        ("bonferroni1936",),
    ),
    "chisq": (
        "显著性门槛",
        "自由度 1 的 χ² 临界值（p < 0.05 / 0.01 / 0.001 / 0.0001），LL ≥ 临界值的行保留",
        (),
    ),
    "dice": ("Dice", "Dice = 2 · O₁₁ / (R₁ + C₁)", ("dice1945",)),
    "log_ratio": (
        "Log Ratio",
        "Log Ratio = log₂((O₁₁ / R₁) / (O₂₁ / R₂))，频次为 0 时以 0.5 代入",
        ("hardie2014",),
    ),
    "log_ratio_ci": (
        "Log Ratio 95% 置信区间",
        "log₂ 尺度，SE = √(1/O₁₁ + 1/O₂₁)，频次为 0 时以 0.5 代入",
        ("hardie2014",),
    ),
    "pct_diff": (
        "%DIFF",
        "%DIFF = (目标每百万 − 参照每百万) / 参照每百万 × 100，参照频次为 0 时以 0.5 代入",
        ("gabrielatos2012",),
    ),
    "odds_ratio": (
        "Odds Ratio",
        "OR = (O₁₁ / (R₁ − O₁₁)) / (O₂₁ / (R₂ − O₂₁))，频次为 0 时以 0.5 代入",
        (),
    ),
    "mi": ("MI", "MI = log₂(O₁₁ / E₁₁)", ("church1990", "evert2004")),
    "mi3": ("MI3", "MI3 = log₂(O₁₁³ / E₁₁)", ("oakes1998",)),
    "t": ("T", "T = (O₁₁ − E₁₁) / √O₁₁", ("church1991", "evert2004")),
    "z": ("Z", "Z = (O₁₁ − E₁₁) / √E₁₁", ("evert2005",)),
    "logdice": (
        "LogDice",
        "LogDice = 14 + log₂(2 · O₁₁ / (R₁ + C₁))",
        ("rychly2008",),
    ),
    "delta_p_node": (
        "ΔP 搭配词→节点",
        "ΔP = O₁₁ / C₁ − O₁₂ / C₂，即 P(节点 | 搭配词) − P(节点 | 其他词)",
        ("gries2013",),
    ),
    "delta_p_coll": (
        "ΔP 节点→搭配词",
        "ΔP = O₁₁ / R₁ − O₂₁ / R₂，即 P(搭配词 | 节点) − P(搭配词 | 节点以外)",
        ("gries2013",),
    ),
    "translation_dice": (
        "Dice",
        "Dice = 2a / (n + b)，a 为共现句数，n 为命中句数，b 为该词在目标侧的句数",
        ("dice1945",),
    ),
    "translation_ll": (
        "LL",
        "LL = 2 Σ O ln(O / E)，按句计数的 2×2 列联表四格求和",
        ("dunning1993",),
    ),
    # text metrics (types = lower-cased words)
    "ttr": ("TTR", "TTR = 词种 / 词数", ()),
    "sttr": (
        "STTR",
        "每 n 词（STTR 窗口）一段的 TTR 均值，末尾不足一段不计；词数少于 100 的文档不计",
        (),
    ),
    "mtld": (
        "MTLD",
        (
            "顺读、倒读各一遍：累计 TTR 降到 0.72 记一个因子并重新累计，剩余部分记 (1 − TTR) / (1 − 0.72) 个因子；"
            "MTLD = 词数 / 因子数，取两遍均值；词数少于 100 的文档不计"
        ),
        ("mccarthy2010",),
    ),
    "lexical_density": (
        "词汇密度",
        "实词数 / 词数；实词为 UPOS NOUN、PROPN、VERB、ADJ、ADV，或 jieba 词性以 n、v、a、d 开头",
        ("ure1971",),
    ),
    "mean_sentence_length": ("平均句长", "词数 / 至少含一个词的句数", ()),
    "mean_dependency_distance": (
        "平均依存距离",
        "MDD = Σ|支配词序号 − 从属词序号| / 依存数，序号按词计，不含根",
        ("liu2008",),
    ),
    "flesch_reading_ease": (
        "Flesch 易读度",
        "206.835 − 1.015 × 平均句长 − 84.6 × 音节数 / 词数（英文；音节按元音组估计）",
        ("flesch1948",),
    ),
    "flesch_kincaid_grade": (
        "Flesch-Kincaid 年级",
        "0.39 × 平均句长 + 11.8 × 音节数 / 词数 − 15.59（英文）",
        ("kincaid1975",),
    ),
    "coverage": (
        "词次覆盖率",
        "该等级的词次 / 词数 × 100；英文按小写词元、中文按词形匹配词表，未匹配的词计入表外",
        (),
    ),
    "ngsl": (
        "NGSL 1.2",
        "New General Service List 1.2（CC BY-SA 4.0），等级为 SFI 排名段 1–1000、1001–2000、2001–2809",
        ("browne2023",),
    ),
    "mann_whitney": (
        "Mann-Whitney U",
        "每篇文档的每百万词为一个观测，n 为两组文档总数",
        ("mann1947",),
    ),
    "wilcoxon": ("Wilcoxon 符号秩检验", "每篇文档为一对", ()),
    "spearman": (
        "Spearman ρ",
        "每篇文档的字段值与每百万词的秩相关；p 值按 t 分布（自由度 n − 2），双侧",
        ("spearman1904",),
    ),
    "word_sketch": (
        "词汇画像",
        (
            "按依存关系分组，强度为 logDice（Rychlý 2008）；"
            "logDice = 14 + log₂(2O / (f节点 + f搭配词))，在各关系内计算"
        ),
        ("kilgarriff2004", "kilgarriff2014"),
    ),
    "logdice_diff": (
        "logDice 差",
        "logDice(A) − logDice(B)，一方没有该搭配时其 logDice 记 0",
        (),
    ),
}

# result column → metric key, where they differ
COLUMN_METRIC = {
    "target_pm": "per_million",
    "target_norm_range": "norm_range",
    "part_range_pct": "part_range",
    "log_ratio_ci_low": "log_ratio_ci",
    "log_ratio_ci_high": "log_ratio_ci",
    "diff": "logdice_diff",
}

METHODS = {
    "frequency": "频次",
    "ngrams": "n-gram",
    "collocations": "搭配",
    "keywords": "关键词",
    "distribution": "分布",
    "breakdown": "命中分解",
    "translations": "候选译法",
    "text_metrics": "文本指标",
    "vocab_profile": "词汇等级",
    "compare": "对比",
    "word_sketch": "词汇画像",
    "sketch_diff": "近义词对比",
}
UNITS = {
    "word": "词形",
    "lemma": "词元",
    "pos": "词性",
    "deprel": "依存关系",
    "span_label": "片段标签",
    "relation_label": "关系标签",
}
BY = {
    "word": "词形",
    "lemma": "词元",
    "pos": "词性",
    "left1": "左一词",
    "right1": "右一词",
}
PARTS = {"document": "每篇文档", "segments": "按词数等分 10 段"}
LAYER_KINDS = {
    "pos": "词性",
    "dep": "依存",
    "span": "片段",
    "relation": "关系",
    "alignment": "对齐",
}
TOTALS = {
    "per_million": "每百万词",
    "target_language": "译文语言",
    "scope_aligned_sentences": "范围内有对齐的句数",
    "group_by": "分组字段",
    "language": "语言",
    "lemma": "词元",
    "lemma_a": "词元 A",
    "lemma_b": "词元 B",
    "tokens": "总词数",
    "sentences": "句数",
    "documents_hit": "有命中的文档数",
    "documents": "文档数",
    "parts": "部分数",
    "hits": "命中数",
    "node_hits": "节点命中数",
    "r1": "窗口词位总数 R₁",
    "hit_sentences": "命中句数",
    "aligned_sentences": "有对齐的命中句数",
    "unaligned": "无对齐的命中句数",
    "words": "词数",
    "node_freq": "节点词频次",
    "node_freq_a": "词元 A 频次",
    "node_freq_b": "词元 B 频次",
    "items": "对比项数",
    "notes": "说明",
    "docs": "文档数",
    "types": "词种数",
    "ttr": "TTR",
    "target_docs": "目标文档数",
    "target_tokens": "目标词数",
    "target_types": "目标词种数",
    "ref_docs": "参照文档数",
    "ref_tokens": "参照词数",
    "ref_types": "参照词种数",
    "hidden": "停用词隐藏项数",
    "excluded": "无法计算项数",
    "m": "检验词型数",
    "critical": "显著性临界值",
    "ngram_tokens": "n-gram 总数",
    "scale": "列联表放大倍数 S",
    "counted": "计入命中数",
}
SKIP_TOTALS = {
    "comparison",
    "test",
    "truncated",
    "truncated_at",
    "likelihood",
    "threshold",
    "effect",
    "negative",
    "rows_total",
    "rows_visible",
    "window_left",
    "window_right",
}
# written elsewhere in the section, or internal
SKIP_PARAMS = {
    "scope",
    "target",
    "reference",
    "layers",
    "list_id",
    "search",
    "test",
    "item_scopes",
    "snapshot",
    "stoplist",
    "schema",
}
# how the words of a query or of the rows are chosen by their annotations
_ANNOTATED = re.compile(r"[/{]")
WORD_RULE = "总词数的数法：连续的字母（含汉字）为一个词，中文、日文在分词结果内取，其他语言按原文取，撇号、连字符处断开；不分大小写；标点、数字和符号不算词，不计入总词数。"
ANNOTATION_RULE = "词性、词元和依存取该词第一个字所在分词的标注"
DEPENDENCY_RULE = "支配词为数字或符号的依存不计"
VOCAB_BY = {"corpus": "全部范围", "document": "每篇文档"}


def local_time(value: datetime | str | None) -> str:
    """Appendix and export timestamps use the API and worker's shared TZ."""
    if not value:
        return "—"
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace(" UTC", "+00:00"))
    return value.astimezone().strftime("%Y-%m-%d %H:%M")


def _n(v):
    if isinstance(v, bool):
        return "是" if v else "否"
    if isinstance(v, int):
        return f"{v:,}"
    if isinstance(v, float):
        return f"{v:.3f}".rstrip("0").rstrip(".") if abs(v) < 1e6 else f"{v:,.0f}"
    if v is None:
        return "—"
    return str(v)


def as_json(v):
    return json.dumps(v, ensure_ascii=False, sort_keys=True)


def _p10_param(key, v, method):
    """P10 parameters whose wording depends on the method; None when the key is not one of them."""
    if method == "vocab_profile" and key == "by":
        return "按 " + VOCAB_BY.get(v, f"字段 {v}")
    if method == "compare" and key == "by":
        return f"按字段 {v}"
    if method == "distribution" and key == "by":
        return "按" + {"document": "文档", "position": "文档位置"}.get(
            v, v.removeprefix("meta:")
        )
    if key == "metrics" and isinstance(v, list):
        return "指标 " + "、".join(LABELS[m] for m in v)
    if key == "group_by":
        return f"按字段 {v} 分组汇总"
    if key == "sttr_window":
        return f"STTR 窗口 {v} 词"
    if key == "vocab_list" and isinstance(v, dict):
        extra = "；".join(x for x in (v.get("source"), v.get("license")) if x)
        return f"词表 {v.get('name', '')}" + (f"（{extra}）" if extra else "")
    if key in ("lemma", "lemma_a", "lemma_b"):
        names = {"lemma": "词元", "lemma_a": "词元 A", "lemma_b": "词元 B"}
        return f"{names[key]} {v}"
    return None


def _param(key, v, method=None):
    """One parameter as Chinese text, or None to leave it out."""
    if v is None or key in SKIP_PARAMS:
        return None
    if (text := _p10_param(key, v, method)) is not None:
        return text
    if key == "unit":
        return f"单位 {UNITS.get(v, v)}"
    if key == "n":
        return f"n = {v}"
    if key == "pos":
        return f"词性 {v}"
    if key == "pos_pattern":
        return "词性模式 " + " ".join(t or "*" for t in v)
    if key == "contains":
        return f"包含词 {v}"
    if key == "measure":
        return f"排序指标 {METRICS[f'translation_{v}'][0]}"
    if key == "min_freq":
        return f"最低频次 {v}"
    if key == "top":
        return f"显示前 {v}"
    if key == "case_sensitive":
        return "区分大小写" if v else "不区分大小写"
    if key == "min_range":
        return f"最低文档数 {v}"
    if key == "show_negative":
        return "包含负关键词" if v else None
    if key == "likelihood":
        return f"似然公式 {METRICS[v][0]}"
    if key == "threshold":
        names = {
            "p05_bonf": "p < 0.05（Bonferroni 校正）",
            "p01_bonf": "p < 0.01（Bonferroni 校正）",
            "p001_bonf": "p < 0.001（Bonferroni 校正）",
            "p0001_bonf": "p < 0.0001（Bonferroni 校正）",
            "p05": "p < 0.05",
            "p01": "p < 0.01",
            "p001": "p < 0.001",
            "p0001": "p < 0.0001",
            "all": "全部显示",
        }
        return f"显著性门槛 {names[v]}"
    if key == "effect":
        return f"效应量 {METRICS[v][0]}"
    if key == "window_left":
        return f"左窗口 {v}"
    if key == "window_right":
        return f"右窗口 {v}"
    if key == "bins":
        return f"区间数 {v}"
    if key == "by":
        return "分解方式 " + (
            f"元数据 {v[5:]}" if str(v).startswith("meta:") else BY.get(v, v)
        )
    if key == "parts":
        return "部分 " + (
            f"字段 {v[6:]} 的每个值" if str(v).startswith("field:") else PARTS.get(v, v)
        )
    if key == "dispersion":
        return "计算离散度" if v else "不计算离散度"
    if key == "dependencies":
        layer = f"标注层「{v.get('name')}」"
        return f"依存来源 {layer if v['source'] == 'layer' else '语料自带标注'}"
    if key == "items":
        return "指定词 " + "、".join(v)
    if key == "target_language":
        return f"目标语言 {_language(v)}"
    return f"{key} = {as_json(v) if isinstance(v, (dict, list)) else v}"


def _params(method, p: dict) -> list[str]:
    """The parameters that had a part in the result, as Chinese text."""
    unused = set()
    if method == "compare":
        unused.add("items")
    if method == "distribution" and p.get("by") != "position":
        unused.add("bins")
    if not p.get("dispersion"):
        unused.add("parts")
    if method == "keywords" and p.get("items"):
        unused |= {"threshold", "min_freq", "min_range", "show_negative"}
    counted = p.get("unit") or (p.get("by") if method == "breakdown" else None)
    if counted not in ("word", "lemma", "left1", "right1"):
        unused.add("case_sensitive")
    used = ((k, v) for k, v in p.items() if k not in unused)
    return [text for k, v in used if (text := _param(k, v, method))]


def stat_metrics(stat) -> list[str]:
    """Metric keys a statistics result uses: its columns, then its measure parameters."""
    p = stat.get("params") or {}
    method = stat.get("method")
    found = set()
    for key in stat.get("columns") or []:
        key = "per_million" if key.startswith("per_million_") else key
        found.add(COLUMN_METRIC.get(key, key))
    if method == "ngrams" and "per_million" in found:
        found.remove("per_million")
        found.add("ngram_per_million")
    if method in ("keywords", "collocations"):
        found |= {p["likelihood"], p["effect"]}
        if not p.get("items") and p["threshold"] != "all":
            corrected = p["threshold"].endswith("_bonf")
            found.add("bonferroni" if corrected else "chisq")
    if method == "translations":
        found -= {"dice", "ll"}
        found |= {"translation_dice", "translation_ll"}
    if method == "vocab_profile":
        found.add("coverage")
        if (p.get("vocab_list") or {}).get("builtin"):
            found.add("ngsl")
    if method == "compare":
        totals = stat.get("totals") or {}
        test = totals.get("test") or {}
        if (totals.get("comparison") or {}).get("ll") is not None:
            found |= {"ll4", "log_ratio"}
        if test.get("p") is not None or any(
            it.get("p") is not None for it in test.get("items", [])
        ):
            found.add(test["method"])
    if method in ("word_sketch", "sketch_diff"):
        found.add("word_sketch")
        found.discard("logdice")
    return [m for m in METRICS if m in found]


class _Refs:
    def __init__(self, style):
        self.style = style
        self.keys = []

    def cite(self, *keys):
        """In-text citation（作者 年；…）, registering the references."""
        out = []
        for k in keys:
            if k not in self.keys:
                self.keys.append(k)
            out.append(
                REFERENCES[k][1].replace(" & ", " 和 ")
                if self.style == "gbt7714"
                else REFERENCES[k][1]
            )
        return "；".join(out)


FIELD_LABELS = {
    "position": "文档位置",
    "year": "年份",
    "date": "日期",
    "pub_date": "发布日期",
    "publish_date": "发布日期",
    "revision_time": "修订时间",
    "decade": "年代",
    "period": "时期",
    "genre": "体裁",
    "type": "类型",
    "category": "类别",
    "topic": "主题",
    "register": "语域",
    "source": "来源",
    "author": "作者",
    "level": "水平",
    "grade": "年级",
    "gender": "性别",
    "native_language": "母语",
    "l1": "母语",
    "score": "分数",
    "split": "数据划分",
    "lang": "语言",
    "language": "语言",
    "tatoeba_lang": "语言",
    "url": "链接",
    "page_title": "页面标题",
    "title": "标题",
    "matched_terms": "匹配词",
}


def filter_text(filters):
    """Field names, operators and order as on the web pages (lib/conditions.ts); the order is that of JSONB."""
    parts = []
    for key, value in sorted(
        filters.items(), key=lambda f: (len(f[0].encode()), f[0].encode())
    ):
        label = FIELD_LABELS.get(key, key)
        if isinstance(value, dict):
            if "gte" in value and "lte" in value:
                same = value["gte"] == value["lte"]
                text = f"{value['gte']}" + ("" if same else f"–{value['lte']}")
            elif "gte" in value:
                text = f"{value['gte']} 起"
            else:
                text = f"{value['lte']} 止"
        else:
            text = "、".join(map(str, value)) if isinstance(value, list) else str(value)
        parts.append(f"{label} {text}")
    return " · ".join(parts)


def _language(value):
    code = lang_code(value)
    if code in ("", "auto", "und"):
        return "未指定"
    return LANGUAGE_NAMES.get(code, value)


def _corpus_lines(c):
    meta = c.get("meta") or {}
    size = f"{_n(c.get('documents', 0))} 篇文档，{_n(c.get('sentences', 0))} 句，{_n(c.get('tokens', 0))} 词"
    languages = meta.get("languages") or []
    if len(languages) < 2:
        languages = [c.get("language")]
    names = "、".join(_language(lang) for lang in languages)
    parts = [f"**{c['name']}**（语言 {names}）：{size}"]
    for key, label in (
        ("attribution", "来源"),
        ("source_url", "链接"),
        ("license", "许可"),
        ("version", "版本"),
    ):
        if meta.get(key):
            parts.append(f"{label}：{meta[key]}")
    if c.get("indexed_at"):
        parts.append(f"索引日期：{c['indexed_at']}")
    lines = ["- " + "；".join(parts)]
    for s in c.get("subcorpora") or []:
        size = "，".join(
            f"{_n(s[key])} {unit}"
            for key, unit in (
                ("documents", "篇文档"),
                ("sentences", "句"),
                ("tokens", "词"),
            )
            if s.get(key) is not None
        )
        description = filter_text(s.get("filter") or {})
        if s.get("temporary"):
            name = "临时筛选"
        else:
            name = f"子库「{s['name']}」"
            if description:
                description = f"筛选条件 {description}"
        details = "；".join(filter(None, [description, size]))
        lines.append(f"  - {name}" + (f"：{details}" if details else ""))
    return lines


LANGUAGES = {
    "en": "英文",
    "ja": "日文",
    "fr": "法文",
    "de": "德文",
    "es": "西班牙文",
    "ru": "俄文",
}


def _tool_lines(t, refs, version):
    lines = []
    auto, kept = t.get("auto"), t.get("whitespace")
    if auto:
        label = f"中文，自动分词 {auto} 篇" if kept else "中文分词、词性"
        text = f"- {label}：jieba {t['jieba']}，默认词典，关闭新词发现"
        if traditional := t.get("traditional"):
            text += f"；繁体 {traditional} 篇用繁体词典"
        lines.append(text)
    if kept:
        label = f"中文，沿用原有分词 {kept} 篇：" if auto else "中文沿用原有分词；"
        lines.append(
            f"- {label}词性按 jieba {t['jieba']} 的词典标注，词典中没有的词标 x"
        )
    if t.get("zh_dep"):
        lines.append(
            f"- 中文依存：Stanza {t['stanza']} zh-hans 模型，在上述分词上分析（{refs.cite('qi2020')}）"
        )
    models = [code for code in LANGUAGES if code in t.get("languages", ())]
    if models:
        names = "、".join(LANGUAGES[code] for code in models)
        lines.append(
            f"- {names}分词、词性、词元与依存：Stanza {t['stanza']} {'、'.join(models)} 模型（{refs.cite('qi2020')}）"
        )
    for name in t.get("conllu", ()):
        lines.append(f"- 「{name}」沿用文件中的分词与标注")
    lines.append(f"- 检索与统计：{PLATFORM_NAME} {version}")
    return lines


def _search_line(i, s):
    if s.get("semantic"):
        return f"{i}. 语义检索"
    if s.get("outdated"):
        return f"{i}. 旧版本结果 {_n(s['count'])} 条，请重新检索或重算"
    return f"{i}. " + "；".join(search_details(s))


def search_details(s):
    parts = [f"查询式：{s['query']}"]
    if s.get("conditions"):
        parts.append(s["conditions"])
    c = s.get("counts")
    if s.get("error"):
        parts.append(f"计数失败：{s['error']}")
    elif c and c["complete"]:
        parts.append(
            f"命中 {_n(c['hits'])} 次，{_n(c['sentences'])} 句，{_n(c['documents'])} 篇文档"
        )
    else:
        parts.append("加入摘录时计数未完成" if s.get("pinned") else "计数未完成")
    if s.get("searched_at"):
        parts.append(f"检索时间：{local_time(s['searched_at'])}")
    if s.get("changed"):
        parts.append("语料此后有变动")
    return parts


def _totals(totals):
    """Scalars and one level of dicts; lists (P10 groups, relations, notes …) are left out except notes."""
    out = []
    for k, v in (totals or {}).items():
        if k in SKIP_TOTALS or v is None:
            continue
        if isinstance(v, dict):
            inner = "，".join(
                f"{TOTALS.get(a, a)} {_n(b)}"
                for a, b in v.items()
                if not isinstance(b, dict | list)
            )
            if inner:
                out.append(f"{'参照' if k == 'reference' else k}：{inner}")
        elif isinstance(v, list):
            if k == "notes" and v:
                out.append(f"{TOTALS[k]}：{'，'.join(map(str, v))}")
        else:
            if k == "group_by":
                v = FIELD_LABELS.get(v, v)
            elif k in ("language", "target_language"):
                v = _language(v)
            out.append(f"{TOTALS.get(k, k)} {_n(v)}")
    return "；".join(out)


def _annotated(method, p: dict, columns) -> bool:
    """Whether a result depends on the POS, the lemmas or the dependencies of words."""
    if method in ("word_sketch", "sketch_diff"):
        return True
    if method == "vocab_profile":  # English word lists hold lemmas
        return (p.get("vocab_list") or {}).get("language") != "zh"
    if {"lexical_density", "mean_dependency_distance"} & set(columns or ()):
        return True
    if p.get("unit") in ("lemma", "pos", "deprel") and method != "translations":
        return True
    if p.get("by") in ("lemma", "pos") and method == "breakdown":
        return True
    if p.get("pos") or any(p.get("pos_pattern") or ()):
        return True
    searches = (
        [p] if "search" in p else p.get("items", []) if method == "compare" else []
    )
    queries = [item["search"]["definition"]["query"] for item in searches]
    return any(_ANNOTATED.search(q) for q in queries if q)


def uses_dependencies(method, p, columns):
    return (
        method in ("word_sketch", "sketch_diff")
        or (method == "frequency" and p.get("unit") == "deprel")
        or "mean_dependency_distance" in columns
    )


def _counting_lines(method, s, p, totals, refs) -> list[str]:
    """How the words of a result were counted (contracts/p15.md §6.3, contracts/p13.md §八)."""
    columns = s.get("columns") or []
    rules = []
    if method == "ngrams":
        rules.append("n-gram 在文档内连续取，跨句、跨标点，不跨文档")
    if _annotated(method, p, columns):
        rules.append(ANNOTATION_RULE)
    if uses_dependencies(method, p, columns):
        rules.append(DEPENDENCY_RULE)
    lines = [f"- 词：{'；'.join(rules)}"] if rules else []
    if method == "translations":
        lines.append("- 按对齐句内共现排序，不是逐词对应的译文")
    if method == "keywords" and (p.get("reference") or {}).get("wordlist") == "be06":
        lines.append(
            f"- 参照词表：沿用 AntConc（{refs.cite('antconc')}）内置 BE06 的计数"
            f"（500 篇文档，1,181,501 词，含标点；{refs.cite('baker2009')}）"
        )
    if method == "collocations":
        lines.append(
            f"- 窗口：文档内跨句、跨标点。节点每次命中各开左 {p['window_left']}、右 {p['window_right']} 词窗口"
            "（文档首尾不足指定词数的一侧整侧不计，不含命中本身，重叠窗口分别计数，节点自身可作搭配词）；"
            f"2×2 列联表按窗口宽度 S = {totals['scale']} 放大"
            f"（R₁ = 各次命中左右完整窗口的词位总数，C₁ = f(搭配词)·S，N = 总词数·S；{refs.cite('evert2004')}），"
            "出现负数格或分母为 0 的行不列出"
        )
    stoplist = p.get("stoplist")
    if isinstance(stoplist, dict) and stoplist.get("name"):
        count = stoplist.get("count")
        if count is None and isinstance(stoplist.get("words"), list):
            count = len(stoplist["words"])
        hidden = totals.get("hidden")
        parts = [f"停用词表「{stoplist['name']}」"]
        if count is not None:
            parts.append(f"共 {_n(count)} 词")
        if hidden is not None:
            parts.append(f"隐藏 {_n(hidden)} 项")
        rule = (
            "任一位置命中停用词即隐藏该行，不改变总词数、n-gram 总数与名次"
            if method == "ngrams"
            else "只隐藏命中停用词的行，不改变总词数、检验词型数 m、似然值、效应量与名次"
        )
        if method == "translations":
            rule = "只隐藏命中停用词的行，不改变共现句数、Dice 与 LL"
        lines.append(f"- 停用词：{'，'.join(parts)}；{rule}")
    return lines


def _test_formula(method, test):
    n = test.get("n")
    finish = "数据用整洁数据导出，x、y 为各查询的每百万词一列"
    rule = "双侧，渐近法，做并列校正，不做连续性校正；效应量 r = |Z| / √n"
    if method == "mann_whitney":
        return (
            f"每篇文档的每百万词为一个观测，n 为两组文档总数。{rule}，n 为 {n} 篇。"
            "SPSS：分析 › 非参数检验 › 旧对话框 › 2 个独立样本，看“渐近显著性（双尾）”。"
            "R：`wilcox.test(x, y, exact = FALSE, correct = FALSE)`，输出的 W 是第一组的 U，本文的 U 取两组中较小的一个。"
            + finish
        )
    if method == "wilcoxon":
        return (
            f"每篇文档为一对，剔除两项相同的 {test['zeros']} 对，n 为余下的 {n} 对；V 为第一项较大的各对的秩和。"
            f"{rule}，n 为 {n} 对；也有教材以观测总数 2n 为分母，本例为 {test['r'] / 2**0.5:.3f}，引用时请写明用的是哪一种。"
            "SPSS：分析 › 非参数检验 › 旧对话框 › 2 个相关样本，勾选“威尔科克森”，看“渐近显著性（双尾）”。"
            "R：`d <- round(x - y, 6); wilcox.test(d[d != 0], exact = FALSE, correct = FALSE)`。"
            + finish
        )
    return (
        "p 值按 t 分布，自由度 n − 2，双侧。SPSS：分析 › 相关 › 双变量，勾选“斯皮尔曼”。"
        'R：`cor.test(x, y, method = "spearman", exact = FALSE)`。'
        "数据用整洁数据导出，x 为所选数值字段一列，y 为该查询的每百万词一列"
    )


def _stat_lines(sec, i, s, refs):
    method = s.get("method", "")
    p = s.get("params") or {}
    totals = s.get("totals") or {}
    head = f"### {sec}.{i} {METHODS.get(method, method)}"
    lines = [head, ""]
    if s.get("outdated"):
        return [*lines, f"- {OUTDATED}", ""]
    scope = f"- 范围：{s.get('scope') or '—'}"
    if s.get("reference"):
        scope += f"；参照：{s['reference']}"
    lines.append(scope)
    lines += _counting_lines(method, s, p, totals, refs)
    lines.extend(f"- {line}" for line in s.get("conditions", []))
    if method == "distribution" and p["by"] == "document":
        lines.append(
            "- 离散度：首词位置 q 从 1 算，篇长 N，分入第 ⌊10q/N⌋ 段（0–9），末词计入命中数 f，不入段。各段命中数为 xᵢ，μ = f/10，σ = √(Σ(xᵢ − μ)²/10)，D = 1 − σ/(3μ)。"
        )
    if method in ("word_sketch", "sketch_diff"):
        lines.append("- 例句按同句查找，可能多于表中次数。")
    if method == "compare" and "documents" in s.get("columns", []):
        lines.append("- 总篇数为该项范围内的全部文档数，包括没有命中的文档。")
    diff = totals.get("comparison") or {}
    if diff.get("documents") == "same":
        a, b = (item["label"] for item in p["items"])
        lines.append(
            f"- 同一批文档的频率比 = {a}的每百万词 ÷ {b}的每百万词，{b}为 0 时不计算。"
        )
    if diff.get("ll") is not None:
        lines.append(
            "- 两组文档互不重叠，LL = 2Σ O ln(O/E)，按两组的命中和未命中四格计算。"
        )
    if params := _params(method, p):
        lines.append("- 参数：" + "；".join(params))
    if totals:
        lines.append("- 规模：" + _totals(totals))
    metrics = stat_metrics(s)
    if metrics:
        lines.append("- 指标：")
        for m in metrics:
            name, formula, keys = METRICS[m]
            if m in ("wilcoxon", "mann_whitney", "spearman"):
                formula = _test_formula(m, totals["test"])
            if m == "word_sketch":
                refs.cite("rychly2008")
            cite = f"（{refs.cite(*keys)}）" if keys else ""
            text = formula if formula.startswith(name) else f"{name}：{formula}"
            lines.append(f"  - {text}{cite}")
    lines.append(f"- 计算时间：{local_time(s.get('created_at'))}")
    lines.append("")
    return lines


def _pct(v):
    """Proportions of the sample summary are fractions (0–1)."""
    return "—" if v is None else f"{v * 100:.1f}%"


def _layer_lines(sec, i, layer, refs):
    kind = LAYER_KINDS.get(layer.get("kind"), layer.get("kind"))
    lines = [f"### {sec}.{i} {layer['name']}（{kind}层）", ""]
    if layer.get("label_set"):
        labels = (
            f"，{layer['labels']} 个标签" if layer.get("labels") is not None else ""
        )
        lines.append(f"- 标签集：{layer['label_set']}{labels}")
    mode = "多人独立标注" if layer.get("mode") == "multi" else "单人标注"
    lines.append(
        f"- 标注方式：{mode}，标注人数 {layer.get('annotators', 1)}；条目数 {_n(layer.get('items', 0))}"
    )
    ag = layer.get("agreement")
    if ag and (ag.get("kappa") is not None or ag.get("alpha") is not None):
        parts = []
        if ag.get("kappa") is not None:
            parts.append(
                f"Cohen κ（两两平均）{ag['kappa']:.3f}（{refs.cite('cohen1960')}）"
            )
        if ag.get("alpha") is not None:
            parts.append(
                f"Krippendorff α（名义）{ag['alpha']:.3f}（{refs.cite('krippendorff2004')}）"
            )
        lines.append(
            f"- 一致性：{'；'.join(parts)}；比较单元 {_n(ag.get('n', 0))} 个（各标注者均已完成的单元）"
        )
    if layer.get("sample"):
        lines.extend(_sample_lines(layer["sample"], layer["sample_summary"], refs))
    lines.append("")
    return lines


def _sample_lines(sample, summary, refs):
    n, m, k, r = (summary[key] for key in ("sampled", "reviewed", "valid", "rejected"))
    old = summary["outdated"]
    complete = not old and m == n
    exact = summary["exhaustive"]
    if old:
        lines = [f"- 抽样：{OUTDATED_SAMPLE}"]
        coding = f"- 编码：抽样 {_n(n)} 条，已审阅 {_n(m)} 条，其中有效 {_n(k)} 条，排除 {_n(r)} 条"
    else:
        lines = [
            (
                f"- 抽样：从检索第 {sample['search_number']} 条的全部 {_n(summary['total_hits'])} 条命中中"
                f"按随机种子 {sample['seed']} 等概率无放回抽取 {_n(n)} 条；抽样时间 {local_time(sample['created_at'])}"
            )
        ]
        reviewed = _n(m) if complete else f"{_n(m)} / {_n(n)}"
        coding = f"- 编码：已审阅 {reviewed} 条，其中有效 {_n(k)} 条，排除 {_n(r)} 条"
        if not complete:
            coding += f"；占有效例句的比例基于已审阅 {reviewed} 条"
        elif exact:
            coding += "；全部命中都已审阅，各标签为实际条数"
        else:
            coding += (
                f"；估计有效命中约 {_n(summary['estimate_valid'])} 条。占有效例句的比例以有效例句为分母；"
                "估计全库条数 = 全部命中 × 条数 ÷ 已审阅条数；"
                f"区间为 95% Wilson 区间（{refs.cite('wilson1927')}），估计条数的区间下限不低于已审阅中该类的条数，"
                "上限不超过全部命中减去已审阅中其他类的条数"
            )
    lines.append(coding)
    if not summary["labels"]:
        return lines
    proportion = "占有效例句"
    if m:
        base = f"，基于已审阅 {_n(m)} / {_n(n)} 条" if not complete and not old else ""
        proportion += f"（共 {_n(k)} 条{base}）"
    headings = ["标签", "条数", proportion]
    if complete:
        if exact:
            headings.append("全库条数")
        else:
            headings[-1] += " 95% 区间"
            headings.append(f"估计全库条数（按已审阅 {_n(m)} 条推算） 95% 区间")
    lines += [
        "",
        "| " + " | ".join(headings) + " |",
        "| " + " | ".join(["---"] * len(headings)) + " |",
    ]
    for row in summary["labels"]:
        pct = _pct(row["pct"])
        if complete and not exact and row["ci_low"] is not None:
            pct += f"（{_pct(row['ci_low'])}–{_pct(row['ci_high'])}）"
        cells = [row.get("name") or row["label"], _n(row["count"]), pct]
        if complete:
            estimate = _n(row["estimate"])
            if not exact:
                estimate = f"约 {estimate}（{_n(row['estimate_low'])}–{_n(row['estimate_high'])}）"
            cells.append(estimate)
        lines.append("| " + " | ".join(cells) + " |")
    return lines


def _corpus_citation(c, style):
    """Built-in corpus entry from Corpus.meta; None when it has no attribution or license."""
    meta = c.get("meta") or {}
    if not (meta.get("attribution") or meta.get("license")):
        return None
    name, version = c["name"], meta.get("version")
    if style == "gbt7714":
        out = f"{meta.get('attribution') or name}. {name}[DS/OL]"
        if version:
            out += f". 版本 {version}"
        if meta.get("license"):
            out += f". 许可 {meta['license']}"
        if meta.get("source_url"):
            out += f". {meta['source_url']}"
        return out + "."
    out = f"{name}" + (f" (Version {version})" if version else "") + " [Data set]."
    if meta.get("attribution"):
        out += f" {meta['attribution']}."
    if meta.get("license"):
        out += f" License: {meta['license']}."
    if meta.get("source_url"):
        out += f" {meta['source_url']}"
    return out


def _platform_citation(version, style):
    if style == "gbt7714":
        return f"{PLATFORM_NAME}[CP/OL]. 版本 {version}. {PLATFORM_URL}."
    return f"{PLATFORM_NAME} (Version {version}) [Computer software]. {PLATFORM_URL}"


def build(data: dict, style: str = "gbt7714") -> dict:
    if style not in STYLES:
        raise ValueError(f"未知引用格式：{style}")
    refs = _Refs(style)
    md = ["# 方法附录", ""]
    section = 0

    corpora = data.get("corpora") or []
    if corpora:
        section += 1
        md += [f"## {section} 语料", ""]
        for c in corpora:
            md += _corpus_lines(c)
        md.extend(["- " + WORD_RULE, ""])

    version = platform_version()
    tools = data.get("tools") or {}
    section += 1
    md += [f"## {section} 处理工具", "", *_tool_lines(tools, refs, version), ""]

    first_result = len(md)
    searches = data.get("searches") or []
    if searches:
        section += 1
        md += [f"## {section} 检索", ""]
        md += [_search_line(i, s) for i, s in enumerate(searches, 1)]
        md.append("")

    stats = data.get("stats") or []
    if stats:
        section += 1
        md += [f"## {section} 统计", ""]
        for i, s in enumerate(stats, 1):
            md += _stat_lines(section, i, s, refs)

    layers = data.get("layers") or []
    if layers:
        section += 1
        md += [f"## {section} 标注", ""]
        for i, layer in enumerate(layers, 1):
            md += _layer_lines(section, i, layer, refs)

    if not corpora and first_result < len(md):
        md.insert(first_result + 2, "- " + WORD_RULE)

    keys = sorted(refs.keys, key=lambda k: REFERENCES[k][0].lower())
    citations = [reference(k, style) for k in keys]
    citations += [
        x for c in corpora if c.get("builtin") and (x := _corpus_citation(c, style))
    ]
    citations.append(_platform_citation(version, style))
    section += 1
    md += [f"## {section} 参考文献", ""]
    md += [f"{i}. {c}" for i, c in enumerate(citations, 1)]
    return {"markdown": "\n".join(md).rstrip() + "\n", "citations": citations}
