/* 内置中文公版精排示范书：《人间词话（精排节选）》——王国维（已过版权保护期） */
(function () {
  const SAMPLE_BOOK = {
    id: "sample_renjian",
    title: "人间词话（精排节选）",
    author: "王国维",
    isSample: true,
    cover: "",
    addedAt: 1700000000000,
    lastReadAt: 1700000000000,
    chapterCount: 4,
    chapters: [
      {
        title: "卷上 · 境界说",
        html: `
          <h1>卷上 · 境界说</h1>
          <p>词以境界为最上。有境界则自成高格，自有名句。五代北宋之词所以独绝者在此。</p>
          <p>有造境，有写境，此理想与写实二派之所由分。然二者颇难分别。因大诗人所造之境，必合乎自然；所写之境，亦必邻于理想故也。</p>
          <blockquote>
            <p>有有我之境，有无我之境。“泪眼问花花不语，乱红飞过秋千去。”“可堪孤馆闭春寒，杜鹃声里斜阳暮。”有我之境也。</p>
            <p>“采菊东篱下，悠然见南山。”“寒波澹澹起，白鸟悠悠下。”无我之境也。</p>
          </blockquote>
          <p>有我之境，以我观物，故物我皆著我之色彩。无我之境，以物观物，故不知何者为我，何者为物。古人为词，写有我之境者为多，然未始不能写无我之境，此在豪杰之士能自树立耳。</p>
          <p>无我之境，人唯于静中得之。有我之境，于由动之静时得之。故一优美，一宏壮也。</p>
          <div class="footnote">注：此节选采用公版底本整理，用于示范 Folio 中文出版书的衬线排印、引用块、首行缩进与注释样式。</div>
        `,
      },
      {
        title: "古今成大事业者三境",
        html: `
          <h1>古今成大事业者三境</h1>
          <p>古今之成大事业、大学问者，必经过三种之境界：</p>
          <blockquote>
            <p>第一境：“昨夜西风凋碧树，独上高楼，望尽天涯路。”此第一境也。</p>
            <p>第二境：“衣带渐宽终不悔，为伊消得人憔悴。”此第二境也。</p>
            <p>第三境：“众里寻他千百度，蓦然回首，那人却在，灯火阑珊处。”此第三境也。</p>
          </blockquote>
          <p>此等语皆非大词人不能道。然遽以此意解释诸词，恐为晏、欧诸公所不许也。</p>
          <p>词人之言，往往无心而得，后世读之，则随所见而有深浅之别。此正是经典文字历久弥新之处。</p>
        `,
      },
      {
        title: "隔与不隔",
        html: `
          <h1>隔与不隔</h1>
          <p>问“隔”与“不隔”之别，曰：陶谢之诗不隔，延年则稍隔矣。东坡之诗不隔，山谷则稍隔矣。</p>
          <p>“池塘生春草”、“空梁落燕泥”等二句，妙处唯在不隔。词亦如是。即以一人一词论，如欧阳公《少年游》咏春草上半阕云：“阑干十二独凭春，晴碧远连云。二月三月，千里万里，行色苦愁人。”语语都在目前，便是不隔。</p>
          <p>白石写景之作，如“二十四桥仍在，波心荡、冷月无声。”“数峰清苦，商略黄昏雨。”“高树晚蝉，说西风消息。”虽格韵高绝，然如雾里看花，终隔一层。</p>
          <p>生年不满百，常怀千岁忧。昼短苦夜长，何不秉烛游！如是真切之语，读者自能会意于纸背。</p>
        `,
      },
      {
        title: "读词随笔",
        html: `
          <h1>读词随笔</h1>
          <p>诗人对宇宙人生，须入乎其内，又须出乎其外。入乎其内，故能写之；出乎其外，故能观之。入乎其内，故有生气；出乎其外，故有高致。</p>
          <p>读书亦复如是：沉浸于文辞结构之间，感受作者一呼一吸；偶而抽身而出，则见章节脉络、时代风貌与个人心境相互映照。</p>
          <p>长按选中任意一段文字，即可体验 Folio 的四色划线与写想法功能；点击屏幕中央呼出菜单，可随时调整字体、字号、行距与护眼主题。</p>
        `,
      },
    ],
  };

  function openSampleBook() {
    return {
      title: SAMPLE_BOOK.title,
      author: SAMPLE_BOOK.author,
      cover: "",
      spine: SAMPLE_BOOK.chapters.map((c, i) => ({ id: "ch_" + i, href: "", fullPath: "" })),
      toc: SAMPLE_BOOK.chapters.map((c, i) => ({ label: c.title, chapterIndex: i })),
      async loadChapterHtml(i) {
        return SAMPLE_BOOK.chapters[i] ? SAMPLE_BOOK.chapters[i].html : "";
      },
      async loadChapterPlainText(i) {
        if (!SAMPLE_BOOK.chapters[i]) return "";
        const d = document.createElement("div");
        d.innerHTML = SAMPLE_BOOK.chapters[i].html;
        return (d.textContent || "").replace(/\s+/g, " ").trim();
      },
      dispose() {},
    };
  }

  window.FolioSample = { SAMPLE_BOOK, openSampleBook };
})();
