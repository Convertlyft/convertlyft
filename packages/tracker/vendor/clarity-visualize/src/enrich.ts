import { helper, Layout } from "clarity-js";
import { Layout as DecodedLayout } from "clarity-decode";
import { NodeData } from "@clarity-types/visualize";

// Modified by Convertlyft (CVL-473): the ingest masks a phone-shaped digit run in an attribute to "•"
// (db/src/rec-scrub.ts scrubText), e.g. Shopify's `shopify-section-template--24153952469261__main`. The
// recorder chose its selector on the raw value, where a digit makes it skip that id or class; "•" is not a
// digit, so on the masked value the player used it and every key below differed. A mask stands for a digit here.
const Masked = /\u2022/g;
function unmasked(attributes: { [key: string]: string }): { [key: string]: string } {
    let id = attributes["id"];
    let cls = attributes["class"];
    if (!(id && id.indexOf("\u2022") >= 0) && !(cls && cls.indexOf("\u2022") >= 0)) { return attributes; }
    let out = { ...attributes };
    if (id) { out["id"] = id.replace(Masked, "0"); }
    if (cls) { out["class"] = cls.replace(Masked, "0"); }
    return out;
}

export class EnrichHelper {
        
    children: { [key: number]: number[] };
    nodes: { [key: number]: NodeData };
    
    constructor() {
        this.reset();
    }

    public reset = (): void => {
        this.children = {};
        this.nodes = {};
        helper.selector.reset();
    }

    public selectors = (event: DecodedLayout.DomEvent): DecodedLayout.DomEvent => {
        event.data.forEach && event.data.forEach(d => {
            let parent = this.nodes[d.parent];
            let children = this.children[d.parent] || [];
            let node = this.nodes[d.id] || { tag: d.tag, parent: d.parent, previous: d.previous };
            let attributes = d.attributes || {};

            /* Track parent-child relationship for this element */
            if (node.parent !== d.parent) {
                let childIndex = d.previous === null ? 0 : children.indexOf(d.previous) + 1;
                children.splice(childIndex, 0, d.id);

                // Stop tracking this node from children of previous parent
                if (node.parent !== d.parent) {
                    let exParent = this.children[node.parent];
                    let nodeIndex = exParent ? exParent.indexOf(d.id) : -1;
                    if (nodeIndex >= 0) {
                        this.children[node.parent].splice(nodeIndex, 1);
                    }
                }
                node.parent = d.parent;
            } else if (children.indexOf(d.id) < 0) { children.push(d.id); }

            /* Get current position */
            node.position = this.position(d.id, d.tag, node, children, children.map(c => this.nodes[c]));

            /* For backward compatibility, continue populating current selector and hash like before in addition to beta selector and hash */
            let input: Layout.SelectorInput = { id: d.id, tag: d.tag, prefix: parent ? [parent.alpha, parent.beta] : null, position: node.position, attributes: unmasked(attributes) };

            // Get stable selector
            // We intentionally use "null" value for empty selectors to keep parity with v0.6.25 and before.
            let selectorAlpha = helper.selector.get(input, Layout.Selector.Alpha);
            d.selectorAlpha = selectorAlpha.length > 0 ? selectorAlpha : null;
            d.hashAlpha = selectorAlpha.length > 0 ? helper.hash(d.selectorAlpha) : null;
            
            // Get beta selector
            let selectorBeta = helper.selector.get(input, Layout.Selector.Beta);
            d.selectorBeta = selectorBeta.length > 0 ? selectorBeta : null;
            d.hashBeta = selectorBeta.length > 0 ? helper.hash(d.selectorBeta) : null;

            /* Track state for future reference */
            node.alpha = selectorAlpha;
            node.beta = selectorBeta;
            this.nodes[d.id] = node;
            if (d.parent) { this.children[d.parent] = children; }                             
        });
        return event;
    }
    
    private position = (id: number, tag: string, child: NodeData, children: number[], siblings: NodeData[]): number => {
        child.position = 1;
        let idx = children ? children.indexOf(id) : -1;
        while (idx-- > 0) {
            if (tag === siblings[idx].tag) {
                child.position = siblings[idx].position + 1;
                break;
            }
        }
        return child.position;
    }
}