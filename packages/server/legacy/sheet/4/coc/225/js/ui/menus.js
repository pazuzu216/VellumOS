class ContextMenu {
    constructor() {
        this.activeMenu = null;
        this.init();
    }

    init() {
        // Global click to close menus
        document.addEventListener('click', (e) => {
            if (this.activeMenu && !e.target.closest('.context-menu')) {
                this.close();
            }
        });
    }

    show(x, y, items) {
        this.close();

        const menu = document.createElement('div');
        menu.className = 'context-menu';
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;

        items.forEach(item => {
            const el = document.createElement('div');
            el.className = 'context-menu-item';
            el.textContent = item.label;
            if (item.action) {
                el.onclick = () => {
                    item.action();
                    this.close();
                };
            }
            menu.appendChild(el);
        });

        document.body.appendChild(menu);
        this.activeMenu = menu;

        // Ensure menu stays on screen
        const rect = menu.getBoundingClientRect();
        if (rect.right > window.innerWidth) {
            menu.style.left = `${window.innerWidth - rect.width - 5}px`;
        }
        if (rect.bottom > window.innerHeight) {
            menu.style.top = `${window.innerHeight - rect.height - 5}px`;
        }
    }

    close() {
        if (this.activeMenu) {
            this.activeMenu.remove();
            this.activeMenu = null;
        }
    }
}

class Dropdown {
    static toggle(id) {
        const list = document.getElementById(id);
        if (list) {
            list.classList.toggle('show');
        }
    }

    static closeAll() {
        document.querySelectorAll('.dropdown-content.show').forEach(el => {
            el.classList.remove('show');
        });
    }
}

window.ContextMenu = ContextMenu;
window.Dropdown = Dropdown;
