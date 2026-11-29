import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error.message || 'Terjadi kesalahan aplikasi.' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#070B12] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[#0D131F] border border-rose-500/40 rounded-lg p-6 space-y-4">
            <h2 className="text-lg font-semibold text-rose-400">Kesalahan Sinkronisasi Terminal</h2>
            <p className="text-sm text-slate-300 font-mono break-words">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-sm font-medium bg-sky-600 hover:bg-sky-500 text-white rounded-md transition-colors"
            >
              Muat Ulang Terminal
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
