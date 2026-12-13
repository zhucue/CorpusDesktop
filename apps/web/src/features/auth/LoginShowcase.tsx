import { Fragment } from "react";
import { Icon } from "../../components/Icon";
import "../../components/results/chain.css";

/**
 * Login page, left side: a still of the search page (no API calls), drawn with the app's own classes so it follows
 * the real page. The rows are real sentences of UD English EWT 2.18 train + dev, i.e. the built-in corpus
 * "UD 英文 EWT"; the counts are those of `{lemma=make}` on it (451 / 439 / 226, as measured in
 * doc/browser-test-plan.md S-10), the words right of the hit by frequency. The breakdown is the first word right of
 * each hit, lower-cased, over all 451 hits. The picture is inert: nothing in it can be focused or clicked.
 */

interface Row {
  left: string;
  hit: string;
  right: string;
  doc: string;
  sent: number;
}

const ROWS: Row[] = [
  { left: "You are correct, I will", hit: "make", right: "the appropriate changes and give you another review before sending execution papers.", doc: "email-enronsent29_01", sent: 60 },
  { left: "I'll", hit: "make", right: "the change.", doc: "email-enronsent05_02", sent: 66 },
  { left: 'Jump Diffusion Model and have followed your paper "', hit: "Making", right: 'the most of mean reversion" to estimate the mean reversion speed.', doc: "email-enronsent19_02", sent: 8 },
  { left: "Mike Day, our outside counsel, will", hit: "make", right: "the presentation on our behalf.", doc: "email-enronsent05_02", sent: 43 },
  { left: "I've never felt the need to write a review or", hit: "make", right: "a complaint before, but after the way I was spoken to", doc: "reviews-374604", sent: 1 },
  { left: "Can't you", hit: "make", right: "a decent cup of coffee?", doc: "reviews-187875", sent: 2 },
  { left: "to access CDEC's online profile in order for us to", hit: "make", right: "a decision to avoid running the compressor during CDEC's peak load periods.", doc: "email-enronsent10_01", sent: 15 },
  { left: "It", hit: "makes", right: "a huge difference.", doc: "answers-20111108104228AA6z9uZ_ans", sent: 4 },
  { left: "at its marked price even after admitting they had", hit: "made", right: "a mistake.", doc: "reviews-077298", sent: 2 },
  { left: "Everyone was so friendly and really went out of their way to", hit: "make", right: "sure everything went well.", doc: "reviews-042416", sent: 6 },
  { left: "extremely thorough and cross checks her work to", hit: "make", right: "sure my hair is perfect.", doc: "reviews-030811", sent: 2 },
  { left: "The affordable rent", hit: "makes", right: "it possible for an inspired chef to serve his high quality fare", doc: "reviews-187266", sent: 10 },
  { left: "Holly - the owner, knows exactly how to", hit: "make", right: "you feel beautiful in clothes.", doc: "reviews-120992", sent: 1 },
  { left: "And, having only two days", hit: "makes", right: "you realize what you have with your family.", doc: "answers-20111107193044AAvUYBv_ans", sent: 19 },
  { left: "I decided it was time to grow up and", hit: "made", right: "an appointment.", doc: "reviews-156953", sent: 4 },
  { left: "I have attempted to revise them to", hit: "make", right: "them clearer.", doc: "email-enronsent13_01", sent: 67 },
  { left: "I have been interrupted 20 times while responding, so I hope that it", hit: "makes", right: "sense.", doc: "email-enronsent01_02", sent: 41 },
  { left: "Well, I'll try to", hit: "make", right: "this short.", doc: "answers-20111108091921AAaLK4e_ans", sent: 5 },
];

const RIGHT_ONE: [string, number][] = [
  ["the", 47],
  ["a", 46],
  ["sure", 43],
  ["it", 30],
  ["me", 14],
  ["you", 12],
  ["an", 11],
  ["them", 10],
  ["him", 8],
  ["up", 8],
];

/** An Ant Design small select as drawn on the search page. */
function Sel({ children, width }: { children: React.ReactNode; width: number }) {
  return (
    <span className="ss-sel" style={{ width }}>
      <span>{children}</span>
      <Icon name="down" size={12} />
    </span>
  );
}

/** Each word is a box of its own: the edge of a column hides it whole. */
const Words = ({ text }: { text: string }) => text.split(" ").map((w, i) => <Fragment key={i}>{i > 0 && " "}<b>{w}</b></Fragment>);

export function LoginShowcase() {
  const top = RIGHT_ONE[0][1];
  return (
    <section className="signin-stage" aria-hidden inert>
      <div className="ss-win">
        <div className="ss-top">
          <span className="ss-title">检索</span>
          <span className="ss-crumb">
            UD 英文 EWT
            <Icon name="down" size={12} />
          </span>
          <Icon name="right" size={14} className="ss-crumb-sep" />
          <span className="ss-crumb">
            不限子库
            <Icon name="down" size={12} />
          </span>
          <span className="seg-mini ss-mode">
            <button type="button" aria-selected="true">
              查询式
            </button>
            <button type="button">语义</button>
          </span>
          <span className="btn s ss-save">
            <Icon name="plus" size={14} />
            保存
          </span>
        </div>
        <div className="ss-body">
          <div className="card ss-q">
            <div className="ss-qrow">
              <span className="btn lg icon">
                <Icon name="history" size={18} />
              </span>
              <div className="query-input ss-qbox">
                {"{lemma=make}"}
                <span className="ss-caret" />
              </div>
              <span className="btn p lg">
                <Icon name="search" />
                检索
              </span>
            </div>
            <div className="ss-tools">
              <span className="small muted">插入</span>
              <span className="chip ui">
                词性
                <Icon name="down" size={12} />
              </span>
              <span className="chip">词/n</span>
              <span className="chip ss-more">$3</span>
              <span className="chip ss-more">+条件</span>
              <span className="chip ss-more">-排除</span>
              <span className="chip ss-most">"精确"</span>
              <span className="chip ui">
                更多语法
                <Icon name="down" size={12} />
              </span>
              <span className="ss-parse">
                <span className="q">{"{lemma=make}"}</span>
                <span className="tag t-line ss-attr">
                  词元 <b className="mono">make</b>
                </span>
                <span className="ok">
                  <Icon name="check" size={14} />
                  可检索
                </span>
              </span>
              <span className="ss-check">
                <i>
                  <Icon name="check" size={12} />
                </i>
                不跨句、不跨标点
              </span>
            </div>
          </div>
          <div className="card ss-results">
            <div className="ss-sum">
              <span className="ss-counts">
                <span className="k">命中</span>
                <b>451</b>
                <span>次</span>
                <span className="sep">·</span>
                <b>439</b>
                <span>句</span>
                <span className="sep">·</span>
                <b>226</b>
                <span>篇</span>
              </span>
              <span className="ss-dist">
                <span className="k">分布</span>
                <Sel width={120}>数据划分</Sel>
                <span className="btn xs">计算</span>
              </span>
            </div>
            <div className="ss-tbar">
              <span className="seg-mini">
                <button type="button" aria-selected="true">
                  10 词
                </button>
                <button type="button">40 字</button>
                <button type="button">整句</button>
                <button type="button">整段</button>
              </span>
              <span className="pos-toggle">
                <button className="switch" type="button" role="switch" aria-checked={false} />
                <span>词性</span>
              </span>
              <span className="ss-menus">
                <span className="btn s">
                  <Icon name="sigma" size={14} />
                  分析
                  <Icon name="down" size={14} />
                </span>
                <span className="btn s">
                  <Icon name="download" size={14} />
                  导出
                  <Icon name="down" size={14} />
                </span>
              </span>
            </div>
            <div className="chain">
              <span className="cap cap-q">{"{lemma=make}"}</span>
              <Icon name="right" size={12} />
              <span className="cap">
                <span className="cap-t">排序 右 3 词 · 频次</span>
              </span>
              <span className="cap-add">
                <Icon name="plus" size={14} />
              </span>
            </div>
            <table className="ss-kwic">
              <colgroup>
                <col />
                <col className="c-n" />
                <col />
                <col className="c-s" />
                <col className="c-a" />
              </colgroup>
              <thead>
                <tr>
                  <th className="l">左语境</th>
                  <th className="n">命中</th>
                  <th>右语境</th>
                  <th className="s">出处</th>
                  <th className="a" />
                </tr>
              </thead>
              <tbody>
                {ROWS.map((r, i) => (
                  <tr key={i} style={{ ["--i" as string]: i }}>
                    <td className="l">
                      <div className="ss-lt">
                        <span>
                          <Words text={r.left} />
                        </span>
                      </div>
                    </td>
                    <td className="n">
                      <span className="hit">{r.hit}</span>
                    </td>
                    <td className="r">
                      <div className="ss-rt">
                        <Words text={r.right} />
                      </div>
                    </td>
                    <td className="s">
                      <span className="ss-src">
                        <span className="n">{r.doc}</span>
                        <span className="loc">句 {r.sent}</span>
                      </span>
                    </td>
                    <td className="a">
                      <span className="pin-btn">
                        <Icon name="tree" size={14} />
                        <span className="act-l">依存</span>
                      </span>
                      <span className="pin-btn">
                        <Icon name="term" size={14} />
                        <span className="act-l">术语</span>
                      </span>
                      <span className="pin-btn">
                        <Icon name="insert" size={14} />
                        <span className="act-l">插入</span>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card ss-split">
            <h3>
              命中分解<span>按右一词</span>
            </h3>
            <div className="ss-bars">
              {RIGHT_ONE.map(([w, n], i) => (
                <div className="ss-bar" key={w}>
                  <span className="w">{w}</span>
                  <span className="b">
                    <i style={{ width: `${(n / top) * 100}%`, ["--i" as string]: i }} />
                  </span>
                  <span className="c">{n}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
