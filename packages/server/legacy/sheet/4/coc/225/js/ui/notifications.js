class Toast {
    static show(message, type = 'info', duration = 3000) {
        let container = document.getElementById('toast-container');
        if (!container) {
            container = document.createElement('div');
            container.id = 'toast-container';
            document.body.appendChild(container);
        }

        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        toast.textContent = message;

        container.appendChild(toast);

        // Animation
        setTimeout(() => toast.classList.add('show'), 10);

        // Remove
        setTimeout(() => {
            toast.classList.remove('show');
            setTimeout(() => toast.remove(), 300);
        }, duration);
    }
}

class Modal {
    static show(content, title = '') {
        // Simple modal implementation
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        // Ensure the overlay is visible (default CSS is hidden)
        overlay.style.display = 'flex';

        const modal = document.createElement('div');
        modal.className = 'modal-window';

        const header = document.createElement('div');
        header.className = 'modal-header';
        header.innerHTML = `<h3>${title}</h3><button class="modal-close">&times;</button>`;

        const body = document.createElement('div');
        body.className = 'modal-body';
        body.innerHTML = content;

        modal.appendChild(header);
        modal.appendChild(body);
        overlay.appendChild(modal);

        document.body.appendChild(overlay);

        // Close handlers
        const close = () => overlay.remove();
        header.querySelector('.modal-close').onclick = close;
        overlay.onclick = (e) => { if (e.target === overlay) close(); };
    }
}

window.Toast = Toast;
window.Modal = Modal;
