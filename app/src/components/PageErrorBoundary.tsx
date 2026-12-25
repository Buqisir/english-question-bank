import { Component, type ReactNode } from 'react'
import { BootstrapError } from '../publicVocabularyBootShell.tsx'
import { reportPageError } from '../services/clientLog.ts'

/**
 * 启动以后的兜底（BUB-708）：页面代码取不到（开着页面时赶上部署）或渲染出错时，React 会把整棵页面卸掉，只剩空白。
 * 这里接住，换成和启动失败同一个「页面暂时打不开」。不自动刷新，免得丢没保存的东西。
 * 接住的错不再走 window 的 error 事件，所以自己报给改进日志。
 */
export class PageErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  // 按后退离开打不开的那一页：照新地址重新画。
  private retry = () => { if (this.state.failed) this.setState({ failed: false }) }

  componentDidMount() {
    window.addEventListener('popstate', this.retry)
  }

  componentWillUnmount() {
    window.removeEventListener('popstate', this.retry)
  }

  componentDidCatch(error: unknown) {
    reportPageError(error)
  }

  render() {
    return this.state.failed ? <BootstrapError /> : this.props.children
  }
}
