// Flaxia OpenUI component/function/action library (docs/theia.md §3 Generative UI).
// Uses framework-agnostic @openuidev/lang-core only (no React packages).
import {
  action,
  createLibrary,
  defineAction,
  defineComponent,
  defineFunction,
  type Library,
  type LibraryJSONSchema,
  markReactive,
  type PromptSpec,
} from '@openuidev/lang-core';
import { z } from 'zod';
import {
  THEIA_OPENUI_ACTIONS,
  THEIA_OPENUI_COMPONENTS,
  THEIA_OPENUI_FUNCTIONS,
  THEIA_OPENUI_LIBRARY_ID,
  THEIA_OPENUI_ROOT,
} from './manifest.ts';

export {
  THEIA_OPENUI_ACTIONS,
  THEIA_OPENUI_COMPONENTS,
  THEIA_OPENUI_FUNCTIONS,
  THEIA_OPENUI_LIBRARY_ID,
  THEIA_OPENUI_ROOT,
} from './manifest.ts';

const childrenSchema = () =>
  z.array(z.any()).describe('Child components, either inline calls or references to named statements');

function reactiveString(description: string): z.ZodString {
  const schema = z.string().describe(description);
  markReactive(schema);
  return schema;
}

function reactiveBoolean(description: string): z.ZodBoolean {
  const schema = z.boolean().describe(description);
  markReactive(schema);
  return schema;
}

const Card = defineComponent({
  name: 'Card',
  props: z.object({
    children: childrenSchema().describe('Content of the card'),
    title: z.string().optional().describe('Optional card title'),
  }),
  description: 'Rounded container card; the program root',
  component: null,
});

const Col = defineComponent({
  name: 'Col',
  props: z.object({
    children: childrenSchema().describe('Vertical stack contents'),
    gap: z.number().optional().describe('Spacing between children'),
    align: z.enum(['start', 'center', 'end', 'stretch']).optional().describe('Cross-axis alignment'),
  }),
  description: 'Vertical stack layout',
  component: null,
});

const Row = defineComponent({
  name: 'Row',
  props: z.object({
    children: childrenSchema().describe('Horizontal row contents'),
    gap: z.number().optional().describe('Spacing between children'),
    align: z.enum(['start', 'center', 'end', 'stretch']).optional().describe('Cross-axis alignment'),
    wrap: z.boolean().optional().describe('Wrap children onto multiple lines'),
  }),
  description: 'Horizontal row layout',
  component: null,
});

const Title = defineComponent({
  name: 'Title',
  props: z.object({
    text: z.string().describe('Heading text'),
    level: z
      .union([z.literal(1), z.literal(2), z.literal(3)])
      .optional()
      .describe('Heading size'),
  }),
  description: 'Section heading',
  component: null,
});

const Text = defineComponent({
  name: 'Text',
  props: z.object({
    content: z.union([z.string(), z.array(z.any())]).describe('Text string or array of inline nodes'),
    muted: z.boolean().optional().describe('Render in a muted style'),
  }),
  description: 'Body text paragraph',
  component: null,
});

const Caption = defineComponent({
  name: 'Caption',
  props: z.object({
    text: z.string().describe('Small caption text'),
  }),
  description: 'Small muted caption',
  component: null,
});

const Badge = defineComponent({
  name: 'Badge',
  props: z.object({
    text: z.string().describe('Badge label'),
    tone: z.enum(['neutral', 'info', 'success', 'warning', 'danger']).optional().describe('Semantic color tone'),
  }),
  description: 'Small status pill',
  component: null,
});

const List = defineComponent({
  name: 'List',
  props: z.object({
    items: z.array(z.string()).describe('List item strings'),
    ordered: z.boolean().optional().describe('Render as a numbered list'),
  }),
  description: 'Bulleted or numbered list',
  component: null,
});

const Table = defineComponent({
  name: 'Table',
  props: z.object({
    columns: z.array(z.string()).describe('Column header labels'),
    rows: z.array(z.array(z.string())).describe('Row cells, each row matching the columns'),
  }),
  description: 'Simple data table',
  component: null,
});

const Button = defineComponent({
  name: 'Button',
  props: z.object({
    label: z.string().describe('Button label'),
    action: action().describe('Action step(s) executed on click'),
    variant: z.enum(['solid', 'outline', 'ghost']).optional().describe('Visual style'),
    disabled: z.boolean().optional().describe('Disable interaction'),
  }),
  description: 'Interactive button wired to an action',
  component: null,
});

const Input = defineComponent({
  name: 'Input',
  props: z.object({
    value: reactiveString('Bound $variable for the input value'),
    label: z.string().optional().describe('Field label'),
    placeholder: z.string().optional().describe('Placeholder text'),
  }),
  description: 'Single-line text input bound to a $variable',
  component: null,
});

const TextArea = defineComponent({
  name: 'TextArea',
  props: z.object({
    value: reactiveString('Bound $variable for the multiline value'),
    label: z.string().optional().describe('Field label'),
    placeholder: z.string().optional().describe('Placeholder text'),
    rows: z.number().optional().describe('Visible line count'),
  }),
  description: 'Multiline text input bound to a $variable',
  component: null,
});

const Checkbox = defineComponent({
  name: 'Checkbox',
  props: z.object({
    value: reactiveBoolean('Bound $variable for the checked state'),
    label: z.string().optional().describe('Checkbox label'),
  }),
  description: 'Boolean checkbox bound to a $variable',
  component: null,
});

const Select = defineComponent({
  name: 'Select',
  props: z.object({
    value: reactiveString('Bound $variable for the selected option'),
    options: z.array(z.string()).describe('Selectable option labels/values'),
    label: z.string().optional().describe('Field label'),
  }),
  description: 'Dropdown select bound to a $variable',
  component: null,
});

const Divider = defineComponent({
  name: 'Divider',
  props: z.object({}),
  description: 'Horizontal divider line',
  component: null,
});

const Link = defineComponent({
  name: 'Link',
  props: z.object({
    label: z.string().describe('Link text'),
    href: z.string().describe('Target URL; http:// or https:// only'),
  }),
  description: 'External link (http/https URLs only)',
  component: null,
});

const HtmlView = defineComponent({
  name: 'HtmlView',
  props: z.object({
    html: z.string().describe('Raw HTML document or fragment to render in an always-visible sandboxed iframe preview'),
    title: z.string().optional().describe('Optional accessible preview title'),
  }),
  description: 'Always-visible sandboxed HTML preview iframe (size-capped, opaque origin)',
  component: null,
});

const Clamp = defineFunction({
  name: 'Clamp',
  description: 'Clamp a number between min and max',
  params: z.object({
    value: z.number(),
    min: z.number(),
    max: z.number(),
  }),
  returns: z.number(),
  fn: ({ value, min, max }) => Math.min(Math.max(value, min), max),
});

const Percent = defineFunction({
  name: 'Percent',
  description: 'Whole-number percentage of part / total (0 when total is 0)',
  params: z.object({
    part: z.number(),
    total: z.number(),
  }),
  returns: z.number(),
  fn: ({ part, total }) => (total === 0 ? 0 : Math.round((part / total) * 100)),
});

const Default = defineFunction({
  name: 'Default',
  description: 'Use value unless it is null, undefined or empty string',
  params: z.object({
    value: z.any(),
    fallback: z.any(),
  }),
  returns: z.any(),
  fn: ({ value, fallback }) => (value === null || value === undefined || value === '' ? fallback : value),
});

const CopyToClipboard = defineAction({
  name: 'CopyToClipboard',
  description: 'Copy text to the clipboard',
  params: z.object({
    text: z.string().describe('Text to copy'),
  }),
});

let cachedLibrary: Library<null, typeof CopyToClipboard> | null = null;

export function getTheiaOpenUiLibrary(): Library<null, typeof CopyToClipboard> {
  if (!cachedLibrary) {
    cachedLibrary = createLibrary<null, typeof CopyToClipboard>({
      id: THEIA_OPENUI_LIBRARY_ID,
      root: THEIA_OPENUI_ROOT,
      components: [
        Card,
        Col,
        Row,
        Title,
        Text,
        Caption,
        Badge,
        List,
        Table,
        Button,
        Input,
        TextArea,
        Checkbox,
        Select,
        Divider,
        Link,
        HtmlView,
      ],
      functions: [Clamp, Percent, Default],
      actions: [CopyToClipboard],
    });
  }
  return cachedLibrary;
}

let cachedSchema: LibraryJSONSchema | null = null;

export function getTheiaOpenUiLibrarySchema(): LibraryJSONSchema {
  if (!cachedSchema) cachedSchema = getTheiaOpenUiLibrary().toJSONSchema();
  return cachedSchema;
}

export function getTheiaOpenUiLibrarySpec(): PromptSpec {
  return getTheiaOpenUiLibrary().toSpec();
}

// Keep manifest lists and definitions in lockstep at module load.
function assertManifestParity(): void {
  const library = getTheiaOpenUiLibrary();
  const components = Object.keys(library.components);
  if (components.join(',') !== THEIA_OPENUI_COMPONENTS.join(',')) {
    throw new Error('Theia OpenUI component manifest is out of sync with library.ts');
  }
  const functions = Object.keys(library.functions ?? {});
  if (functions.join(',') !== THEIA_OPENUI_FUNCTIONS.join(',')) {
    throw new Error('Theia OpenUI function manifest is out of sync with library.ts');
  }
  const actions = Object.keys(library.actions ?? {});
  if (actions.join(',') !== THEIA_OPENUI_ACTIONS.join(',')) {
    throw new Error('Theia OpenUI action manifest is out of sync with library.ts');
  }
}
assertManifestParity();
