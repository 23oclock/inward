import { parseTodoPrefix, tokenizeInline } from '@inward/core';

export interface MathRange {
  from: number;
  to: number;
  innerFrom: number;
  innerTo: number;
  displayMode: boolean;
  formula: string;
}

export interface LatexSnippet {
  trigger: string;
  label: string;
  /** Insertion template using $0 for initial cursor position */
  template: string;
  /** Preview LaTeX rendered in autocomplete list */
  preview: string;
  /** Optional short alias triggers expanded on Tab (without backslash) */
  aliases?: string[];
}

export const LATEX_SNIPPETS: LatexSnippet[] = [
  // Spacing & Display
  { trigger: '\\quad', label: '1em 间距', template: '\\quad $0', preview: 'a\\quad b', aliases: ['quad'] },
  { trigger: '\\qquad', label: '2em 间距', template: '\\qquad $0', preview: 'a\\qquad b', aliases: ['qquad'] },
  { trigger: '\\hspace', label: '自定义水平间距', template: '\\hspace{$0}', preview: 'a\\hspace{1em}b' },
  { trigger: '\\phantom', label: '占位隐藏', template: '\\phantom{$0}', preview: 'a\\phantom{x}b' },
  { trigger: '\\displaystyle', label: '行间大号样式', template: '\\displaystyle $0', preview: '\\displaystyle\\sum_{i=1}^n' },
  { trigger: '\\textstyle', label: '行内紧凑样式', template: '\\textstyle $0', preview: '\\textstyle\\sum_{i=1}^n' },

  // Structures, Fractions, Roots & Delimiters
  { trigger: '\\frac', label: '分数', template: '\\frac{$0}{}', preview: '\\frac{a}{b}', aliases: ['frac', '//'] },
  { trigger: '\\dfrac', label: '大号分数', template: '\\dfrac{$0}{}', preview: '\\dfrac{a}{b}', aliases: ['dfrac'] },
  { trigger: '\\tfrac', label: '小号分数', template: '\\tfrac{$0}{}', preview: '\\tfrac{a}{b}' },
  { trigger: '\\binom', label: '二项式系数', template: '\\binom{$0}{}', preview: '\\binom{n}{k}', aliases: ['binom'] },
  { trigger: '\\sqrt', label: '根号', template: '\\sqrt{$0}', preview: '\\sqrt{x}', aliases: ['sqrt', 'sq'] },
  { trigger: '\\boxed', label: '公式加框', template: '\\boxed{$0}', preview: '\\boxed{x}', aliases: ['boxed'] },
  { trigger: '\\overline', label: '上横线', template: '\\overline{$0}', preview: '\\overline{AB}' },
  { trigger: '\\underline', label: '下横线', template: '\\underline{$0}', preview: '\\underline{x}' },
  { trigger: '\\overbrace', label: '上花括号', template: '\\overbrace{$0}^{}', preview: '\\overbrace{a+b}^{n}' },
  { trigger: '\\underbrace', label: '下花括号', template: '\\underbrace{$0}_{}', preview: '\\underbrace{a+b}_{n}' },
  { trigger: '\\overset', label: '上方标注', template: '\\overset{$0}{}', preview: '\\overset{def}{=}' },
  { trigger: '\\underset', label: '下方标注', template: '\\underset{$0}{}', preview: '\\underset{x}{\\min}' },
  { trigger: '\\cancel', label: '斜线约去', template: '\\cancel{$0}', preview: '\\cancel{x}' },
  { trigger: '\\left(', label: '自适应圆括号', template: '\\left( $0 \\right)', preview: '\\left( x \\right)', aliases: ['lr(', 'lrb'] },
  { trigger: '\\left[', label: '自适应方括号', template: '\\left[ $0 \\right]', preview: '\\left[ x \\right]', aliases: ['lr['] },
  { trigger: '\\left\\{', label: '自适应花括号', template: '\\left\\{ $0 \\right\\}', preview: '\\left\\{ x \\right\\}', aliases: ['lr{'] },
  { trigger: '\\left|', label: '自适应绝对值', template: '\\left| $0 \\right|', preview: '\\left| x \\right|', aliases: ['lr|', 'abs'] },
  { trigger: '\\lfloor', label: '向下取整', template: '\\lfloor $0 \\rfloor', preview: '\\lfloor x \\rfloor', aliases: ['floor'] },
  { trigger: '\\lceil', label: '向上取整', template: '\\lceil $0 \\rceil', preview: '\\lceil x \\rceil', aliases: ['ceil'] },
  { trigger: '\\langle', label: '尖括号/内积', template: '\\langle $0 \\rangle', preview: '\\langle x, y \\rangle', aliases: ['angle', 'ip'] },

  // Calculus & Big Operators
  { trigger: '\\sum', label: '求和', template: '\\sum_{$0}^{}', preview: '\\sum_{i=1}^{n}', aliases: ['sum'] },
  { trigger: '\\int', label: '积分', template: '\\int_{$0}^{}', preview: '\\int_{a}^{b}', aliases: ['int'] },
  { trigger: '\\iint', label: '二重积分', template: '\\iint_{$0}', preview: '\\iint_{D}' },
  { trigger: '\\iiint', label: '三重积分', template: '\\iiint_{$0}', preview: '\\iiint_{V}' },
  { trigger: '\\oint', label: '曲线/环路积分', template: '\\oint_{$0}', preview: '\\oint_{C}' },
  { trigger: '\\lim', label: '极限', template: '\\lim_{$0 \\to }', preview: '\\lim_{x \\to \\infty}', aliases: ['lim'] },
  { trigger: '\\limsup', label: '上极限', template: '\\limsup_{$0}', preview: '\\limsup_{n}' },
  { trigger: '\\liminf', label: '下极限', template: '\\liminf_{$0}', preview: '\\liminf_{n}' },
  { trigger: '\\prod', label: '连乘', template: '\\prod_{$0}^{}', preview: '\\prod_{i=1}^{n}', aliases: ['prod'] },
  { trigger: '\\bigcup', label: '并集连算', template: '\\bigcup_{$0}^{}', preview: '\\bigcup_{i=1}^{n}' },
  { trigger: '\\bigcap', label: '交集连算', template: '\\bigcap_{$0}^{}', preview: '\\bigcap_{i=1}^{n}' },
  { trigger: '\\bigoplus', label: '直和连算', template: '\\bigoplus_{$0}', preview: '\\bigoplus_{i}' },
  { trigger: '\\bigotimes', label: '张量积连算', template: '\\bigotimes_{$0}', preview: '\\bigotimes_{i}' },
  { trigger: '\\partial', label: '偏导符号', template: '\\partial $0', preview: '\\partial', aliases: ['part', 'partial'] },
  { trigger: '\\nabla', label: '梯度算子', template: '\\nabla $0', preview: '\\nabla', aliases: ['nabla', 'grad'] },
  { trigger: '\\infty', label: '无穷大', template: '\\infty$0', preview: '\\infty', aliases: ['inf', 'infty', 'ooo'] },

  // Accents & Fonts
  { trigger: '\\vec', label: '向量', template: '\\vec{$0}', preview: '\\vec{v}', aliases: ['vec'] },
  { trigger: '\\hat', label: '尖帽', template: '\\hat{$0}', preview: '\\hat{x}', aliases: ['hat'] },
  { trigger: '\\widehat', label: '宽尖帽', template: '\\widehat{$0}', preview: '\\widehat{xy}' },
  { trigger: '\\bar', label: '上短线', template: '\\bar{$0}', preview: '\\bar{x}', aliases: ['bar'] },
  { trigger: '\\tilde', label: '波浪号', template: '\\tilde{$0}', preview: '\\tilde{x}', aliases: ['tilde'] },
  { trigger: '\\widetilde', label: '宽波浪号', template: '\\widetilde{$0}', preview: '\\widetilde{xy}' },
  { trigger: '\\dot', label: '一阶导点', template: '\\dot{$0}', preview: '\\dot{x}', aliases: ['dot'] },
  { trigger: '\\ddot', label: '二阶导点', template: '\\ddot{$0}', preview: '\\ddot{x}', aliases: ['ddot'] },
  { trigger: '\\mathbb', label: '黑板粗体', template: '\\mathbb{$0}', preview: '\\mathbb{R}', aliases: ['bb', 'mathbb'] },
  { trigger: '\\mathcal', label: '花体字母', template: '\\mathcal{$0}', preview: '\\mathcal{L}', aliases: ['cal', 'mathcal'] },
  { trigger: '\\mathbf', label: '粗体', template: '\\mathbf{$0}', preview: '\\mathbf{A}', aliases: ['bf', 'mathbf'] },
  { trigger: '\\mathrm', label: '正体', template: '\\mathrm{$0}', preview: '\\mathrm{d}x', aliases: ['rm', 'mathrm'] },
  { trigger: '\\mathsf', label: '无衬线体', template: '\\mathsf{$0}', preview: '\\mathsf{T}' },
  { trigger: '\\mathfrak', label: '哥特体', template: '\\mathfrak{$0}', preview: '\\mathfrak{g}' },
  { trigger: '\\boldsymbol', label: '符号加粗', template: '\\boldsymbol{$0}', preview: '\\boldsymbol{\\alpha}' },
  { trigger: '\\text', label: '正文文本', template: '\\text{$0}', preview: '\\text{abc}', aliases: ['text', 'txt'] },
  { trigger: '\\operatorname', label: '自定义算子名', template: '\\operatorname{$0}', preview: '\\operatorname{tr}' },
  { trigger: '\\textcolor', label: '着色文字', template: '\\textcolor{$0}{}', preview: '\\textcolor{#b45309}{x}' },

  // Environments
  {
    trigger: '\\begin{aligned}',
    label: '多行对齐环境',
    template: '\\begin{aligned}\n  $0\n\\end{aligned}',
    preview: '\\begin{aligned}a&=b\\\\c&=d\\end{aligned}',
    aliases: ['aligned', 'align'],
  },
  {
    trigger: '\\begin{cases}',
    label: '分段函数环境',
    template: '\\begin{cases}\n  $0 & \\text{if } \\\\\n   & \\text{otherwise}\n\\end{cases}',
    preview: '\\begin{cases}x & x\\ge 0\\\\-x & x<0\\end{cases}',
    aliases: ['cases'],
  },
  {
    trigger: '\\begin{pmatrix}',
    label: '圆括号矩阵',
    template: '\\begin{pmatrix}\n  $0 &  \\\\\n   & \n\\end{pmatrix}',
    preview: '\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}',
    aliases: ['pmatrix', 'pmat'],
  },
  {
    trigger: '\\begin{bmatrix}',
    label: '方括号矩阵',
    template: '\\begin{bmatrix}\n  $0 &  \\\\\n   & \n\\end{bmatrix}',
    preview: '\\begin{bmatrix}a&b\\\\c&d\\end{bmatrix}',
    aliases: ['bmatrix', 'bmat'],
  },
  {
    trigger: '\\begin{vmatrix}',
    label: '行列式矩阵',
    template: '\\begin{vmatrix}\n  $0 &  \\\\\n   & \n\\end{vmatrix}',
    preview: '\\begin{vmatrix}a&b\\\\c&d\\end{vmatrix}',
    aliases: ['vmatrix', 'vmat'],
  },
  {
    trigger: '\\begin{matrix}',
    label: '无括号矩阵',
    template: '\\begin{matrix}\n  $0 &  \\\\\n   & \n\\end{matrix}',
    preview: '\\begin{matrix}a&b\\\\c&d\\end{matrix}',
    aliases: ['matrix'],
  },
  {
    trigger: '\\begin{gathered}',
    label: '多行居中公式',
    template: '\\begin{gathered}\n  $0\n\\end{gathered}',
    preview: '\\begin{gathered}a=b\\\\c=d\\end{gathered}',
    aliases: ['gathered'],
  },

  // Common Math Functions
  { trigger: '\\sin', label: '正弦', template: '\\sin $0', preview: '\\sin x' },
  { trigger: '\\cos', label: '余弦', template: '\\cos $0', preview: '\\cos x' },
  { trigger: '\\tan', label: '正切', template: '\\tan $0', preview: '\\tan x' },
  { trigger: '\\cot', label: '余切', template: '\\cot $0', preview: '\\cot x' },
  { trigger: '\\sec', label: '正割', template: '\\sec $0', preview: '\\sec x' },
  { trigger: '\\csc', label: '余割', template: '\\csc $0', preview: '\\csc x' },
  { trigger: '\\arcsin', label: '反正弦', template: '\\arcsin $0', preview: '\\arcsin x' },
  { trigger: '\\arccos', label: '反余弦', template: '\\arccos $0', preview: '\\arccos x' },
  { trigger: '\\arctan', label: '反正切', template: '\\arctan $0', preview: '\\arctan x' },
  { trigger: '\\sinh', label: '双曲正弦', template: '\\sinh $0', preview: '\\sinh x' },
  { trigger: '\\cosh', label: '双曲余弦', template: '\\cosh $0', preview: '\\cosh x' },
  { trigger: '\\tanh', label: '双曲正切', template: '\\tanh $0', preview: '\\tanh x' },
  { trigger: '\\log', label: '对数', template: '\\log $0', preview: '\\log x' },
  { trigger: '\\ln', label: '自然对数', template: '\\ln $0', preview: '\\ln x' },
  { trigger: '\\exp', label: '指数函数', template: '\\exp($0)', preview: '\\exp(x)' },
  { trigger: '\\det', label: '行列式', template: '\\det $0', preview: '\\det A' },
  { trigger: '\\dim', label: '维数', template: '\\dim $0', preview: '\\dim V' },
  { trigger: '\\ker', label: '核空间', template: '\\ker $0', preview: '\\ker T' },
  { trigger: '\\max', label: '最大值', template: '\\max $0', preview: '\\max' },
  { trigger: '\\min', label: '最小值', template: '\\min $0', preview: '\\min' },
  { trigger: '\\sup', label: '上确界', template: '\\sup $0', preview: '\\sup' },
  { trigger: '\\inf', label: '下确界', template: '\\inf $0', preview: '\\inf' },
  { trigger: '\\arg', label: '幅角/参数', template: '\\arg $0', preview: '\\arg' },
  { trigger: '\\gcd', label: '最大公约数', template: '\\gcd($0)', preview: '\\gcd(a,b)' },
  { trigger: '\\pmod', label: '同余模', template: '\\pmod{$0}', preview: '\\pmod{n}' },
  { trigger: '\\bmod', label: '二元取模', template: '\\bmod $0', preview: 'a \\bmod b' },

  // Full Greek Alphabet
  { trigger: '\\alpha', label: 'Alpha', template: '\\alpha$0', preview: '\\alpha', aliases: ['alpha'] },
  { trigger: '\\beta', label: 'Beta', template: '\\beta$0', preview: '\\beta', aliases: ['beta'] },
  { trigger: '\\gamma', label: 'Gamma', template: '\\gamma$0', preview: '\\gamma', aliases: ['gamma'] },
  { trigger: '\\Gamma', label: '大写 Gamma', template: '\\Gamma$0', preview: '\\Gamma', aliases: ['Gamma'] },
  { trigger: '\\delta', label: 'Delta', template: '\\delta$0', preview: '\\delta', aliases: ['delta'] },
  { trigger: '\\Delta', label: '大写 Delta', template: '\\Delta$0', preview: '\\Delta', aliases: ['Delta'] },
  { trigger: '\\epsilon', label: 'Epsilon', template: '\\epsilon$0', preview: '\\epsilon' },
  { trigger: '\\varepsilon', label: '变体 Epsilon', template: '\\varepsilon$0', preview: '\\varepsilon', aliases: ['eps', 'epsilon'] },
  { trigger: '\\zeta', label: 'Zeta', template: '\\zeta$0', preview: '\\zeta', aliases: ['zeta'] },
  { trigger: '\\eta', label: 'Eta', template: '\\eta$0', preview: '\\eta', aliases: ['eta'] },
  { trigger: '\\theta', label: 'Theta', template: '\\theta$0', preview: '\\theta', aliases: ['theta'] },
  { trigger: '\\vartheta', label: '变体 Theta', template: '\\vartheta$0', preview: '\\vartheta' },
  { trigger: '\\Theta', label: '大写 Theta', template: '\\Theta$0', preview: '\\Theta', aliases: ['Theta'] },
  { trigger: '\\iota', label: 'Iota', template: '\\iota$0', preview: '\\iota' },
  { trigger: '\\kappa', label: 'Kappa', template: '\\kappa$0', preview: '\\kappa', aliases: ['kappa'] },
  { trigger: '\\lambda', label: 'Lambda', template: '\\lambda$0', preview: '\\lambda', aliases: ['lambda'] },
  { trigger: '\\Lambda', label: '大写 Lambda', template: '\\Lambda$0', preview: '\\Lambda', aliases: ['Lambda'] },
  { trigger: '\\mu', label: 'Mu', template: '\\mu$0', preview: '\\mu', aliases: ['mu'] },
  { trigger: '\\nu', label: 'Nu', template: '\\nu$0', preview: '\\nu' },
  { trigger: '\\xi', label: 'Xi', template: '\\xi$0', preview: '\\xi' },
  { trigger: '\\Xi', label: '大写 Xi', template: '\\Xi$0', preview: '\\Xi' },
  { trigger: '\\pi', label: 'Pi', template: '\\pi$0', preview: '\\pi', aliases: ['pi'] },
  { trigger: '\\Pi', label: '大写 Pi', template: '\\Pi$0', preview: '\\Pi' },
  { trigger: '\\rho', label: 'Rho', template: '\\rho$0', preview: '\\rho', aliases: ['rho'] },
  { trigger: '\\sigma', label: 'Sigma', template: '\\sigma$0', preview: '\\sigma', aliases: ['sigma'] },
  { trigger: '\\Sigma', label: '大写 Sigma', template: '\\Sigma$0', preview: '\\Sigma', aliases: ['Sigma'] },
  { trigger: '\\tau', label: 'Tau', template: '\\tau$0', preview: '\\tau', aliases: ['tau'] },
  { trigger: '\\upsilon', label: 'Upsilon', template: '\\upsilon$0', preview: '\\upsilon' },
  { trigger: '\\phi', label: 'Phi', template: '\\phi$0', preview: '\\phi' },
  { trigger: '\\varphi', label: '变体 Phi', template: '\\varphi$0', preview: '\\varphi', aliases: ['phi'] },
  { trigger: '\\Phi', label: '大写 Phi', template: '\\Phi$0', preview: '\\Phi', aliases: ['Phi'] },
  { trigger: '\\chi', label: 'Chi', template: '\\chi$0', preview: '\\chi', aliases: ['chi'] },
  { trigger: '\\psi', label: 'Psi', template: '\\psi$0', preview: '\\psi', aliases: ['psi'] },
  { trigger: '\\Psi', label: '大写 Psi', template: '\\Psi$0', preview: '\\Psi', aliases: ['Psi'] },
  { trigger: '\\omega', label: 'Omega', template: '\\omega$0', preview: '\\omega', aliases: ['omega'] },
  { trigger: '\\Omega', label: '大写 Omega', template: '\\Omega$0', preview: '\\Omega', aliases: ['Omega'] },

  // Arrows, Relations, Operators, Sets & Logic
  { trigger: '\\to', label: '右箭头', template: '\\to $0', preview: '\\to', aliases: ['->'] },
  { trigger: '\\rightarrow', label: '右箭头', template: '\\rightarrow $0', preview: '\\rightarrow' },
  { trigger: '\\leftarrow', label: '左箭头', template: '\\leftarrow $0', preview: '\\leftarrow', aliases: ['<-'] },
  { trigger: '\\leftrightarrow', label: '双向箭头', template: '\\leftrightarrow $0', preview: '\\leftrightarrow' },
  { trigger: '\\mapsto', label: '映射到', template: '\\mapsto $0', preview: '\\mapsto', aliases: ['|->'] },
  { trigger: '\\implies', label: '蕴含/推出', template: '\\implies $0', preview: '\\implies' },
  { trigger: '\\iff', label: '当且仅当', template: '\\iff $0', preview: '\\iff', aliases: ['iff'] },
  { trigger: '\\Rightarrow', label: '双线右推', template: '\\Rightarrow $0', preview: '\\Rightarrow', aliases: ['=>'] },
  { trigger: '\\Leftarrow', label: '双线左推', template: '\\Leftarrow $0', preview: '\\Leftarrow' },
  { trigger: '\\Leftrightarrow', label: '等价于', template: '\\Leftrightarrow $0', preview: '\\Leftrightarrow', aliases: ['<=>'] },
  { trigger: '\\uparrow', label: '向上箭头', template: '\\uparrow $0', preview: '\\uparrow' },
  { trigger: '\\downarrow', label: '向下箭头', template: '\\downarrow $0', preview: '\\downarrow' },
  { trigger: '\\le', label: '小于等于', template: '\\le $0', preview: '\\le', aliases: ['<='] },
  { trigger: '\\leq', label: '小于等于', template: '\\leq $0', preview: '\\leq' },
  { trigger: '\\ge', label: '大于等于', template: '\\ge $0', preview: '\\ge', aliases: ['>='] },
  { trigger: '\\geq', label: '大于等于', template: '\\geq $0', preview: '\\geq' },
  { trigger: '\\neq', label: '不等于', template: '\\neq $0', preview: '\\neq', aliases: ['!='] },
  { trigger: '\\approx', label: '约等于', template: '\\approx $0', preview: '\\approx', aliases: ['~='] },
  { trigger: '\\equiv', label: '恒等于/同余', template: '\\equiv $0', preview: '\\equiv', aliases: ['==='] },
  { trigger: '\\sim', label: '相似/服从分布', template: '\\sim $0', preview: '\\sim' },
  { trigger: '\\simeq', label: '渐近相等', template: '\\simeq $0', preview: '\\simeq' },
  { trigger: '\\cong', label: '全等/同构', template: '\\cong $0', preview: '\\cong' },
  { trigger: '\\propto', label: '正比于', template: '\\propto $0', preview: '\\propto' },
  { trigger: '\\ll', label: '远小于', template: '\\ll $0', preview: '\\ll' },
  { trigger: '\\gg', label: '远大于', template: '\\gg $0', preview: '\\gg' },
  { trigger: '\\pm', label: '正负号', template: '\\pm $0', preview: '\\pm', aliases: ['+-'] },
  { trigger: '\\mp', label: '负正号', template: '\\mp $0', preview: '\\mp', aliases: ['-+'] },
  { trigger: '\\times', label: '乘号/叉乘', template: '\\times $0', preview: '\\times', aliases: ['xx'] },
  { trigger: '\\div', label: '除号', template: '\\div $0', preview: '\\div' },
  { trigger: '\\cdot', label: '点乘', template: '\\cdot $0', preview: '\\cdot', aliases: ['**'] },
  { trigger: '\\circ', label: '复合/圆圈', template: '\\circ $0', preview: '\\circ' },
  { trigger: '\\oplus', label: '直和/异或', template: '\\oplus $0', preview: '\\oplus' },
  { trigger: '\\otimes', label: '张量积', template: '\\otimes $0', preview: '\\otimes' },
  { trigger: '\\odot', label: '哈达玛积', template: '\\odot $0', preview: '\\odot' },
  { trigger: '\\perp', label: '垂直/正交', template: '\\perp $0', preview: '\\perp' },
  { trigger: '\\parallel', label: '平行', template: '\\parallel $0', preview: '\\parallel' },
  { trigger: '\\angle', label: '角', template: '\\angle $0', preview: '\\angle' },
  { trigger: '\\triangle', label: '三角形', template: '\\triangle $0', preview: '\\triangle' },
  { trigger: '\\cdots', label: '居中省略号', template: '\\cdots $0', preview: '\\cdots', aliases: ['...'] },
  { trigger: '\\ldots', label: '底线省略号', template: '\\ldots $0', preview: '\\ldots' },
  { trigger: '\\vdots', label: '垂直省略号', template: '\\vdots $0', preview: '\\vdots' },
  { trigger: '\\ddots', label: '对角省略号', template: '\\ddots $0', preview: '\\ddots' },
  { trigger: '\\in', label: '属于', template: '\\in $0', preview: '\\in', aliases: ['in'] },
  { trigger: '\\notin', label: '不属于', template: '\\notin $0', preview: '\\notin' },
  { trigger: '\\subset', label: '真子集', template: '\\subset $0', preview: '\\subset', aliases: ['sub'] },
  { trigger: '\\subseteq', label: '子集', template: '\\subseteq $0', preview: '\\subseteq' },
  { trigger: '\\supset', label: '真超集', template: '\\supset $0', preview: '\\supset' },
  { trigger: '\\supseteq', label: '超集', template: '\\supseteq $0', preview: '\\supseteq' },
  { trigger: '\\cup', label: '并集', template: '\\cup $0', preview: '\\cup' },
  { trigger: '\\cap', label: '交集', template: '\\cap $0', preview: '\\cap' },
  { trigger: '\\setminus', label: '差集', template: '\\setminus $0', preview: '\\setminus' },
  { trigger: '\\emptyset', label: '空集', template: '\\emptyset $0', preview: '\\emptyset' },
  { trigger: '\\varnothing', label: '空集符号', template: '\\varnothing $0', preview: '\\varnothing' },
  { trigger: '\\forall', label: '任意', template: '\\forall $0', preview: '\\forall', aliases: ['forall'] },
  { trigger: '\\exists', label: '存在', template: '\\exists $0', preview: '\\exists', aliases: ['exists'] },
  { trigger: '\\neg', label: '逻辑非', template: '\\neg $0', preview: '\\neg' },
  { trigger: '\\land', label: '逻辑与', template: '\\land $0', preview: '\\land' },
  { trigger: '\\lor', label: '逻辑或', template: '\\lor $0', preview: '\\lor' },
  { trigger: '\\therefore', label: '所以', template: '\\therefore $0', preview: '\\therefore' },
  { trigger: '\\because', label: '因为', template: '\\because $0', preview: '\\because' },
  { trigger: '\\ell', label: '花体 l', template: '\\ell$0', preview: '\\ell' },
  { trigger: '\\hbar', label: '约化普朗克常数', template: '\\hbar$0', preview: '\\hbar' },
  { trigger: '\\Re', label: '实部', template: '\\Re $0', preview: '\\Re' },
  { trigger: '\\Im', label: '虚部', template: '\\Im $0', preview: '\\Im' },
];

// Fast lookup map for short Tab-triggered aliases (e.g. `frac`, `//`, `sr`, `cb`, `td`, `->`)
const TAB_ONLY_SHORTCUTS: Array<{ trigger: string; template: string }> = [
  { trigger: 'sr', template: '^2$0' },
  { trigger: 'cb', template: '^3$0' },
  { trigger: 'td', template: '^{$0}' },
  { trigger: '__', template: '_{$0}' },
];

/**
 * Find the math region ($...$ or $$...$$) containing the given cursor/selection.
 * Also supports an empty freshly-inserted `$|$` or `$$|$$` region!
 */
export function findMathRangeAt(
  docText: string,
  selFrom: number,
  selTo: number,
): MathRange | null {
  // 1. Check empty $$|$$ or $|$ around cursor first
  if (selFrom === selTo) {
    if (
      selFrom >= 2 &&
      docText.slice(selFrom - 2, selFrom) === '$$' &&
      docText.slice(selFrom, selFrom + 2) === '$$'
    ) {
      return {
        from: selFrom - 2,
        to: selFrom + 2,
        innerFrom: selFrom,
        innerTo: selFrom,
        displayMode: true,
        formula: '',
      };
    }
    if (
      selFrom >= 1 &&
      docText[selFrom - 1] === '$' &&
      docText[selFrom] === '$' &&
      docText[selFrom - 2] !== '$' &&
      docText[selFrom + 1] !== '$'
    ) {
      return {
        from: selFrom - 1,
        to: selFrom + 1,
        innerFrom: selFrom,
        innerTo: selFrom,
        displayMode: false,
        formula: '',
      };
    }
  }

  // 2. Check parsed math tokens
  const { rest, restOffset } = parseTodoPrefix(docText);
  const tokens = tokenizeInline(rest, restOffset);
  for (const tok of tokens) {
    if (tok.type !== 'math-inline' && tok.type !== 'math-block') continue;
    if (selFrom <= tok.rawEnd && selTo >= tok.rawStart) {
      const delimLen = tok.type === 'math-block' ? 2 : 1;
      return {
        from: tok.rawStart,
        to: tok.rawEnd,
        innerFrom: tok.rawStart + delimLen,
        innerTo: tok.rawEnd - delimLen,
        displayMode: tok.type === 'math-block',
        formula: tok.formula,
      };
    }
  }

  return null;
}

/**
 * Expand a template containing `$0` into `{ insert, cursorOffset }`.
 */
export function expandTemplate(template: string): {
  insert: string;
  cursorOffset: number;
} {
  const idx = template.indexOf('$0');
  if (idx === -1) {
    return { insert: template, cursorOffset: template.length };
  }
  return {
    insert: template.slice(0, idx) + template.slice(idx + 2),
    cursorOffset: idx,
  };
}

/**
 * Detect `\command` autocomplete query while cursor is strictly inside a math region.
 * Requires a single unescaped `\` followed by at least 1 letter so `\\` (line break),
 * `\{`, `\,`, etc. never trigger false popups.
 */
export function detectLatexCommandQuery(
  docText: string,
  cursorPos: number,
  mathRange: MathRange,
): { query: string; from: number; to: number } | null {
  if (cursorPos < mathRange.innerFrom || cursorPos > mathRange.innerTo) {
    return null;
  }
  const beforeInMath = docText.slice(mathRange.innerFrom, cursorPos);
  const match = beforeInMath.match(/(^|[^\\])(\\[a-zA-Z]+)$/);
  if (!match) return null;
  const full = match[2];
  return {
    query: full,
    from: cursorPos - full.length,
    to: cursorPos,
  };
}

export function filterLatexSnippets(query: string, limit = 7): LatexSnippet[] {
  const q = query.trim().toLowerCase();
  const stripped = q.startsWith('\\') ? q.slice(1) : q;
  if (!stripped) return LATEX_SNIPPETS.slice(0, limit);

  const scored: Array<{ item: LatexSnippet; score: number }> = [];
  for (const item of LATEX_SNIPPETS) {
    const trig = item.trigger.slice(1).toLowerCase();
    const label = item.label.toLowerCase();
    const aliasHit = item.aliases?.some((a) => a.toLowerCase().startsWith(stripped));
    if (trig === stripped) {
      scored.push({ item, score: 0 });
    } else if (trig.startsWith(stripped)) {
      scored.push({ item, score: 1 });
    } else if (aliasHit) {
      scored.push({ item, score: 2 });
    } else if (trig.includes(stripped) || label.includes(stripped)) {
      scored.push({ item, score: 3 });
    }
  }

  scored.sort((a, b) => a.score - b.score || a.item.trigger.length - b.item.trigger.length);
  return scored.slice(0, limit).map((s) => s.item);
}

/**
 * Try to expand a short trigger immediately preceding cursor on Tab inside math
 * (e.g. `frac`, `//`, `sum`, `alpha`, `->`, `sr`, `td`, `aligned`, etc.).
 */
export function tryMatchTabSnippet(
  docText: string,
  cursorPos: number,
  mathRange: MathRange,
): { from: number; to: number; insert: string; cursorOffset: number } | null {
  if (cursorPos <= mathRange.innerFrom || cursorPos > mathRange.innerTo) {
    return null;
  }
  const before = docText.slice(mathRange.innerFrom, cursorPos);

  // Build candidate triggers (longest first so `<=` beats `<` and `aligned` beats `in`)
  const candidates: Array<{ trigger: string; template: string; requireBoundary: boolean }> = [];
  for (const s of TAB_ONLY_SHORTCUTS) {
    candidates.push({
      trigger: s.trigger,
      template: s.template,
      requireBoundary: /^[a-zA-Z]+$/.test(s.trigger),
    });
  }
  for (const s of LATEX_SNIPPETS) {
    for (const alias of s.aliases ?? []) {
      candidates.push({
        trigger: alias,
        template: s.template,
        requireBoundary: /^[a-zA-Z]+$/.test(alias),
      });
    }
  }
  candidates.sort((a, b) => b.trigger.length - a.trigger.length);

  for (const cand of candidates) {
    if (!before.endsWith(cand.trigger)) continue;
    const beforeTrigger = before.slice(0, before.length - cand.trigger.length);
    // Avoid matching alphabetic alias inside another word or existing \command
    if (cand.requireBoundary && /[a-zA-Z\\]$/.test(beforeTrigger)) {
      continue;
    }
    const expanded = expandTemplate(cand.template);
    return {
      from: cursorPos - cand.trigger.length,
      to: cursorPos,
      insert: expanded.insert,
      cursorOffset: cursorPos - cand.trigger.length + expanded.cursorOffset,
    };
  }

  return null;
}

/**
 * LaTeX Suite Tab-Out: jump cursor cleanly to the next argument slot `{|}`,
 * past the next closing delimiter `}`, `)`, `]`, past `\end{...}`, or out of `$` / `$$`.
 */
export function computeMathTabOutPosition(
  docText: string,
  cursorPos: number,
  mathRange: MathRange,
): number | null {
  if (cursorPos < mathRange.innerFrom || cursorPos > mathRange.innerTo) {
    return null;
  }

  const afterInMath = docText.slice(cursorPos, mathRange.innerTo);

  // 1. If immediately followed by `}{` (e.g. `\frac{a|}{b}`), jump straight inside the next `{|}`!
  const nextArgMatch = afterInMath.match(/^\}\s*\{/);
  if (nextArgMatch) {
    return cursorPos + nextArgMatch[0].length;
  }

  // 2. If immediately followed by `\right)`, `\right]`, `\right\}`, escaped `\}`, or `\end{...}`, jump past it!
  const rightDelimMatch = afterInMath.match(
    /^\s*(?:\\right(?:[\)\]\|\.]|\\\}|\\rangle)|\\\})/,
  );
  if (rightDelimMatch) {
    return cursorPos + rightDelimMatch[0].length;
  }
  const endEnvMatch = afterInMath.match(/^\s*\\end\{[^}]+\}/);
  if (endEnvMatch) {
    return cursorPos + endEnvMatch[0].length;
  }

  // 3. Look ahead inside the current math expression for the nearest closing delimiter,
  //    `\end{...}`, or next empty `{}` / `_{}` / `^{}` slot!
  const nextCloseIdx = afterInMath.search(/\\\}|[\}\)\]]|\\end\{[^}]+\}/);
  if (nextCloseIdx !== -1) {
    const restFromClose = afterInMath.slice(nextCloseIdx);
    const envMatch = restFromClose.match(/^\\end\{[^}]+\}/);
    if (envMatch) {
      return cursorPos + nextCloseIdx + envMatch[0].length;
    }
    if (restFromClose.startsWith('\\}')) {
      return cursorPos + nextCloseIdx + 2;
    }
    // If the closing `}` is immediately followed by `{` (like `\frac{a| + 1}{b}`), jump into `{|`!
    const closeThenOpen = restFromClose.match(/^\}\s*\{/);
    if (closeThenOpen) {
      return cursorPos + nextCloseIdx + closeThenOpen[0].length;
    }
    // Otherwise jump right past `}`, `)`, or `]`
    return cursorPos + nextCloseIdx + 1;
  }

  // 4. Already past all inner brackets -> Tab-Out completely past the closing `$` or `$$`!
  return mathRange.to;
}

/**
 * Shift+Tab inside math: jump backward to the previous `{` / `(` / `[` or to the start of the math region.
 */
export function computeMathShiftTabPosition(
  docText: string,
  cursorPos: number,
  mathRange: MathRange,
): number | null {
  if (cursorPos <= mathRange.innerFrom || cursorPos > mathRange.to) {
    return null;
  }
  const beforeInMath = docText.slice(mathRange.innerFrom, cursorPos - 1);
  const lastOpen = Math.max(
    beforeInMath.lastIndexOf('{'),
    beforeInMath.lastIndexOf('('),
    beforeInMath.lastIndexOf('['),
  );
  if (lastOpen !== -1) {
    return mathRange.innerFrom + lastOpen + 1;
  }
  return mathRange.innerFrom;
}
