(function() {
  async function request(name, args) {
    const response = await fetch('/api/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args)
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || data === null) throw new Error((data && data.error) || 'サーバーエラー (HTTP ' + response.status + ')');
    return data;
  }

  function runner(onSuccess, onFailure) {
    return new Proxy({}, {
      get(_, name) {
        if (name === 'withSuccessHandler') return handler => runner(handler, onFailure);
        if (name === 'withFailureHandler') return handler => runner(onSuccess, handler);
        return (...args) => request(name, args).then(onSuccess, onFailure);
      }
    });
  }

  window.google = {
    script: {
      run: runner(),
      history: {
        push: state => window.history.pushState(state, ''),
        replace: state => window.history.replaceState(state, ''),
        setChangeHandler: handler => window.addEventListener('popstate', event => handler({ state: event.state }))
      }
    }
  };
})();
