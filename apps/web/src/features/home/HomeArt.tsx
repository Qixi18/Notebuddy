import { useId, useState } from 'react'
import { withApiBase } from '../../api/apiBase'
import { hashId } from '../tree/layout'

const paths = {
  home: 'M3 10 12 3l9 7v11H3z M9 21V12h6v9',
  courses: 'M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15',
  forest: 'M12 22V11m0 5C2 21 0 12 6 9c0-8 12-8 12 0 6 3 4 12-6 7',
  assistant: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 5 2l-2 2v1m0 3v.4',
  'ai-canvas': 'm10 5 2.5 7L20 14l-7.5 2L10 23l-2-7-7-2 7-2zM19 1v7m-3.5-3.5h7',
  recycle: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  upload: 'M12 16V3m-6 6 6-6 6 6M3 14v6h18v-6',
  file: 'M5 2h9l5 5v15H5z M14 2v6h5M12 18v-7l-3 3m3-3 3 3',
  pen: 'm3 17 14-14 4 4L7 21H3zM14 6l4 4M11 21h10',
  review: 'M9 17q0-2-2-4a7 7 0 1 1 10 0q-2 2-2 4zM10 21h4',
  calendar: 'M3 5h18v16H3zM3 10h18M7 2v5m10-5v5',
  clock: 'M3 10a9 9 0 1 1 0 5M2 5v5h5M12 7v6l4 2',
  tag: 'M3 3h9l10 10-9 9L3 12zM8 8h.2',
}
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}
export function palette(name: string) {
  return /人工智能|机器学习|优化|AI/i.test(name)
    ? 1
    : /算法|数据结构|计算机|线性空间/.test(name)
      ? 2
      : /数学|矩阵|代数/.test(name)
        ? 0
        : hashId(name) % 3
}
const themes = [
  ['#d7eeea', '#94d5c9', '#346e69'],
  ['#fde6cb', '#ffb878', '#a65a27'],
  ['#dfe3f8', '#9caeed', '#46588e'],
]
function Diagram({ index }: { index: number }) {
  if (index === 0)
    return (
      <g>
        <path d="M-24 6h48M-10 22v-45M-23 21C-16-10 11 17 22-23M-9-11Q-1-10 2-16" />
        <text x="-23" y="-15">
          f(x)
        </text>
        <text x="2" y="19">
          y = 4
        </text>
      </g>
    )
  if (index === 1)
    return (
      <g>
        {[-16, 0, 16].map((x) => (
          <g key={x}>
            {[-15, 0, 15].map((y) => (
              <g key={y}>
                {x < 16 && (
                  <path
                    opacity=".6"
                    d={`M${x} ${y}L${x + 16} -15M${x} ${y}L${x + 16} 0M${x} ${y}L${x + 16} 15`}
                  />
                )}
                <circle cx={x} cy={y} r="3" fill="#ffdcac" />
              </g>
            ))}
          </g>
        ))}
      </g>
    )
  return (
    <g>
      <path d="M0-17v8H-14V0M0-9h14V0M-14 0v9h-7v8M-14 9h12v8M14 0v17" />
      {[
        [0, -17],
        [-14, 0],
        [14, 0],
        [-21, 17],
        [-2, 17],
        [14, 17],
      ].map(([x, y]) => (
        <rect key={x + ',' + y} x={x - 5} y={y - 4} width="10" height="8" rx="1.5" fill="#deebff" />
      ))}
    </g>
  )
}
export function HomeCover({
  index,
  course = false,
  url,
}: {
  index: number
  course?: boolean
  url?: string | null
}) {
  const id = useId()
  const [failed, setFailed] = useState('')
  const [paper, color, ink] = themes[index]
  if (url && failed !== url)
    return <img className="nb-cover" alt="" src={withApiBase(url)} onError={() => setFailed(url)} />
  return (
    <svg
      aria-hidden="true"
      className="nb-cover"
      style={{ background: course ? paper : undefined }}
      viewBox={course ? '0 0 210 124' : '66 12 78 102'}
      stroke={ink}
      strokeWidth="1.1"
      fill="none"
    >
      <defs>
        <linearGradient id={id} x2="1" y2="1">
          <stop stopColor="#fff" stopOpacity=".46" />
          <stop offset=".6" stopColor={color} />
          <stop offset="1" stopColor={ink} stopOpacity=".23" />
        </linearGradient>
      </defs>
      {course && (
        <g opacity=".55" strokeWidth=".8">
          <g transform="translate(37 42) scale(.63)">
            <Diagram index={index} />
          </g>
          <g transform="translate(172 45) scale(.65)">
            <Diagram index={index} />
          </g>
          <path d="M31 74v20h26zM31 89h5v5M158 81h30" />
          <text x="163" y="77">
            {['√ 2', '∑ w', '1010'][index]}
          </text>
          <text x="166" y="94">
            {['2', 'σ(x)', '0011'][index]}
          </text>
        </g>
      )}
      <g style={{ filter: 'drop-shadow(1px 3px 2px #30291840)' }}>
        <rect x="69" y="15" width="71" height="94" rx="5" fill={color} />
        <rect x="71" y="98" width="68" height="9" rx="4" fill="#fff6e3" />
        <path d="M74 103h64" opacity=".4" />
        <rect x="69" y="15" width="71" height="85" rx="4" fill={color} />
        <rect x="69" y="15" width="71" height="85" rx="4" fill={`url(#${id})`} />
        <path d="M76 16v83" opacity=".5" />
        <path d="M78 16v82" stroke="white" opacity=".4" />
        <g transform="translate(108 58)">
          <Diagram index={index} />
        </g>
      </g>
    </svg>
  )
}
export function Progress({ value }: { value?: number }) {
  return value == null ? null : <progress aria-label="阅读位置" value={value} max={100} />
}
