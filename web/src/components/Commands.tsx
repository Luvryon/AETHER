import { commands } from "../content";
import branch from "../assets/branch.webp";
import pumpkins from "../assets/pumpkins.webp";
import house from "../assets/house.webp";

/**
 * Section 2. A big flipped branch and a pumpkin stack are placed absolutely on the left; the haunted house
 * stands on the ground line at the bottom and is the divider into the next section.
 */
export function Commands() {
  return (
    <div className="s2" id="rituals">
      <div className="tree-big" aria-hidden="true"><div className="branch-wrap"><img className="branch2" src={branch} alt="" /></div></div>
      <img className="totem" src={pumpkins} alt="" aria-hidden="true" />
      <div className="wrap s2-body">
        <section aria-labelledby="h-commands">
          <h2 id="h-commands" data-reveal>{commands.h2}</h2>
          <p className="sub" data-reveal>{commands.sub}</p>
          <dl className="rituals">
            {commands.rows.map((r) => (
              <div className="row" key={r.name} data-row>
                <dt>{r.name}<small>{r.also}</small></dt>
                <dd>{r.body}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
      <div className="s2-ground" aria-hidden="true" />
      <img className="s2-house" src={house} alt="" aria-hidden="true" />
    </div>
  );
}
